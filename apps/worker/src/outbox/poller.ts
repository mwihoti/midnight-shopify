/**
 * OutboxPoller: moves due outbox rows onto BullMQ queues with deterministic job ids.
 *
 * Properties (plan section 6 step 5, section 9):
 *  - each due row is enqueued once; a row whose job id already exists is marked enqueued without
 *    creating work (dedupe);
 *  - enqueue failures (Redis down) are retried on a capped exponential curve, then parked;
 *  - invalid payloads or unknown queues are parked immediately with the reason recorded;
 *  - `stop()` waits for the in-flight tick to finish so no row is left half-marked (graceful
 *    SIGTERM handling in `index.ts`).
 *
 * Storage and queues are injected ports, so this class has no DB or Redis dependency.
 */
import { canRetry, computeBackoffMs, DEFAULT_BACKOFF, type BackoffPolicy } from '../backoff.js';
import { buildJobId } from '../dedupe.js';
import { parseJobPayload, queueForJobType } from '../jobs/index.js';
import type { Logger } from '../logger.js';
import type { QueueRegistry } from '../queues.js';
import type { AttemptOutcome, OutboxRecord, OutboxStore } from './port.js';

export interface OutboxPollerOptions {
  readonly store: OutboxStore;
  readonly queues: QueueRegistry;
  readonly logger?: Pick<Logger, 'info' | 'warn' | 'error' | 'debug'> | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly batchSize?: number | undefined;
  readonly backoff?: BackoffPolicy | undefined;
  readonly clock?: (() => Date) | undefined;
}

export interface TickSummary {
  readonly fetched: number;
  readonly enqueued: number;
  readonly duplicates: number;
  readonly retried: number;
  readonly parked: number;
}

const EMPTY_SUMMARY: TickSummary = {
  fetched: 0,
  enqueued: 0,
  duplicates: 0,
  retried: 0,
  parked: 0,
};

export class OutboxPoller {
  private readonly store: OutboxStore;
  private readonly queues: QueueRegistry;
  private readonly logger: OutboxPollerOptions['logger'];
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly backoff: BackoffPolicy;
  private readonly clock: () => Date;

  private running = false;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<TickSummary> | undefined;
  private ticks = 0;

  constructor(options: OutboxPollerOptions) {
    this.store = options.store;
    this.queues = options.queues;
    this.logger = options.logger;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.batchSize = options.batchSize ?? 100;
    this.backoff = options.backoff ?? DEFAULT_BACKOFF;
    this.clock = options.clock ?? (() => new Date());
    if (this.pollIntervalMs <= 0 || this.batchSize <= 0) {
      throw new RangeError('pollIntervalMs and batchSize must be positive');
    }
  }

  get isRunning(): boolean {
    return this.running;
  }

  get tickCount(): number {
    return this.ticks;
  }

  /** Begin polling. Idempotent. The first tick runs immediately. */
  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext(0);
  }

  /**
   * Stop polling and wait for the in-flight tick (if any) to complete. Idempotent. After this
   * resolves, no further `fetchDueJobs`/`markAttempt` calls will be made.
   */
  async stop(): Promise<void> {
    this.running = false;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.inFlight !== undefined) {
      await this.inFlight.catch(() => undefined);
    }
  }

  /**
   * Run exactly one poll cycle. Safe to call directly from tests. Concurrent calls are serialised
   * (a second caller gets the first caller's result) so rows are never double-fetched by the
   * same process.
   */
  async tick(): Promise<TickSummary> {
    if (this.inFlight !== undefined) {
      return this.inFlight;
    }
    this.inFlight = this.runTick().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick()
        .catch((error: unknown) => {
          this.logger?.error({ err: error }, 'outbox tick failed');
        })
        .finally(() => this.scheduleNext(this.pollIntervalMs));
    }, delayMs);
    // Do not keep the event loop alive for the poller alone; the Redis connection does that.
    this.timer.unref?.();
  }

  private async runTick(): Promise<TickSummary> {
    this.ticks += 1;
    const now = this.clock();
    const due = await this.store.fetchDueJobs({ now, limit: this.batchSize });
    if (due.length === 0) {
      return EMPTY_SUMMARY;
    }

    let enqueued = 0;
    let duplicates = 0;
    let retried = 0;
    let parked = 0;
    const seenThisTick = new Set<string>();

    for (const record of due) {
      const outcome = await this.processRecord(record, seenThisTick, now);
      await this.store.markAttempt({ id: record.id, now, outcome });
      switch (outcome.kind) {
        case 'enqueued':
          if (outcome.duplicate) {
            duplicates += 1;
          } else {
            enqueued += 1;
          }
          break;
        case 'retry':
          retried += 1;
          break;
        case 'parked':
          parked += 1;
          break;
      }
    }

    const summary: TickSummary = { fetched: due.length, enqueued, duplicates, retried, parked };
    this.logger?.debug(summary, 'outbox tick');
    return summary;
  }

  private async processRecord(
    record: OutboxRecord,
    seenThisTick: Set<string>,
    now: Date,
  ): Promise<AttemptOutcome> {
    const parsed = parseJobPayload(record.payload);
    if (!parsed.ok) {
      this.logger?.warn(
        { outboxId: record.id, storeId: record.storeId, reason: parsed.reason },
        'outbox payload invalid; parking row',
      );
      return { kind: 'parked', error: `invalid payload: ${parsed.reason}` };
    }
    const job = parsed.job;
    if (job.type !== record.type) {
      return {
        kind: 'parked',
        error: `payload.type "${job.type}" does not match row type "${record.type}"`,
      };
    }
    if (job.storeId !== record.storeId) {
      // Tenant isolation (plan section 9): the row scope and payload scope must agree.
      return {
        kind: 'parked',
        error: 'payload.storeId does not match outbox row storeId (tenant scope violation)',
      };
    }
    const expectedQueue = queueForJobType(job.type);
    if (record.queue !== expectedQueue) {
      return {
        kind: 'parked',
        error: `job type "${job.type}" belongs on queue "${expectedQueue}", row says "${record.queue}"`,
      };
    }

    let jobId: string;
    try {
      jobId = buildJobId(job.type, record.dedupeKey);
    } catch (error) {
      return { kind: 'parked', error: `invalid dedupe key: ${describe(error)}` };
    }

    if (seenThisTick.has(jobId)) {
      return { kind: 'enqueued', jobId, duplicate: true };
    }

    const queue = this.queues[record.queue];
    try {
      const result = await queue.add(
        job.type,
        { ...job, dedupeKey: record.dedupeKey, outboxId: record.id },
        {
          jobId,
          attempts: this.backoff.maxAttempts,
          backoff: { type: 'exponential', delay: this.backoff.baseMs },
        },
      );
      seenThisTick.add(jobId);
      return { kind: 'enqueued', jobId: result.jobId, duplicate: result.duplicate };
    } catch (error) {
      const failedAttempts = record.attempts + 1;
      const message = describe(error);
      if (!canRetry(failedAttempts, this.backoff)) {
        this.logger?.error(
          { outboxId: record.id, queue: record.queue, failedAttempts, err: error },
          'outbox enqueue attempts exhausted; parking row for operator',
        );
        return { kind: 'parked', error: message };
      }
      const delay = computeBackoffMs(failedAttempts, this.backoff);
      this.logger?.warn(
        { outboxId: record.id, queue: record.queue, failedAttempts, retryInMs: delay },
        'outbox enqueue failed; scheduling retry',
      );
      return { kind: 'retry', error: message, nextAttemptAt: new Date(now.getTime() + delay) };
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
