/**
 * Outbox storage port (plan section 2: DB -> transactional outbox -> background worker).
 *
 * The API writes outbox rows in the same transaction that marks a payment settled and creates
 * entitlements (section 6 step 5). This poller reads due rows and pushes them onto BullMQ. The
 * real implementation (M4, @veilcommerce/db) is a Drizzle repository using
 * `SELECT ... FOR UPDATE SKIP LOCKED`; the in-memory one here exists for unit tests and the
 * M0 process skeleton.
 */
import type { QueueName } from '../queues.js';

export interface OutboxRecord {
  /** Outbox row id (uuid). */
  readonly id: string;
  /** Tenant scope; processors must re-check it against every loaded record (section 9). */
  readonly storeId: string;
  readonly queue: QueueName;
  /** Job type; must match `payload.type`. */
  readonly type: string;
  /** Logical identity of the event, e.g. "payment-settled/<paymentAttemptId>/<providerEventId>". */
  readonly dedupeKey: string;
  /** Validated against the job registry before enqueueing. */
  readonly payload: unknown;
  /** Number of failed *enqueue* attempts so far. */
  readonly attempts: number;
  /** Row becomes due when `availableAt <= now`. */
  readonly availableAt: Date;
  readonly createdAt: Date;
}

export type AttemptOutcome =
  | {
      readonly kind: 'enqueued';
      readonly jobId: string;
      /** True when the queue already had this job id (dedupe hit). */
      readonly duplicate: boolean;
    }
  | {
      readonly kind: 'retry';
      readonly error: string;
      readonly nextAttemptAt: Date;
    }
  | {
      /** Attempts exhausted or payload invalid; parked for an operator, never retried automatically. */
      readonly kind: 'parked';
      readonly error: string;
    };

export interface FetchDueJobsInput {
  readonly now: Date;
  readonly limit: number;
}

export interface MarkAttemptInput {
  readonly id: string;
  readonly now: Date;
  readonly outcome: AttemptOutcome;
}

export interface OutboxStore {
  /**
   * Return up to `limit` rows with `availableAt <= now` that are neither enqueued nor parked,
   * oldest first. Implementations must lock/claim rows so two poller instances never return the
   * same row concurrently (the queue-level dedupe is a safety net, not the primary guard).
   */
  fetchDueJobs(input: FetchDueJobsInput): Promise<OutboxRecord[]>;
  /** Persist the result of one enqueue attempt. */
  markAttempt(input: MarkAttemptInput): Promise<void>;
}
