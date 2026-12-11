/**
 * IN-MEMORY SIMULATION - not for production.
 *
 * Fake of the `QueuePort` with BullMQ's custom-jobId semantics: adding a job whose id already
 * exists is a no-op that reports `duplicate: true`. Lets poller tests run without Redis.
 */
import type { EnqueueOptions, EnqueueResult, QueueName, QueuePort } from '../queues.js';

export interface FakeJob {
  readonly id: string;
  readonly name: string;
  readonly data: unknown;
  readonly options: EnqueueOptions;
  readonly addedAt: number;
}

export class InMemoryQueue implements QueuePort {
  readonly label = 'IN-MEMORY SIMULATION - not for production' as const;
  private readonly jobs = new Map<string, FakeJob>();
  private addCalls = 0;
  private closed = false;
  /** Optional fault injector: throw to simulate Redis being unavailable. */
  failNextAdds = 0;

  constructor(
    readonly name: QueueName,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  async add(jobName: string, data: unknown, options: EnqueueOptions): Promise<EnqueueResult> {
    if (this.closed) {
      throw new Error(`queue ${this.name} is closed`);
    }
    this.addCalls += 1;
    if (this.failNextAdds > 0) {
      this.failNextAdds -= 1;
      throw new Error('simulated queue failure (Redis unavailable)');
    }
    if (options.jobId.includes(':') || /^\d+$/.test(options.jobId)) {
      // Same restriction BullMQ enforces, so tests catch bad ids early.
      throw new Error('Custom Id cannot contain ":" or be an integer');
    }
    if (this.jobs.has(options.jobId)) {
      return { jobId: options.jobId, duplicate: true };
    }
    this.jobs.set(options.jobId, {
      id: options.jobId,
      name: jobName,
      data,
      options,
      addedAt: this.clock(),
    });
    return { jobId: options.jobId, duplicate: false };
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  /** Jobs actually created (duplicates excluded). */
  list(): FakeJob[] {
    return [...this.jobs.values()];
  }

  size(): number {
    return this.jobs.size;
  }

  /** Total `add` invocations, including duplicates and failures. */
  get attempts(): number {
    return this.addCalls;
  }

  get isClosed(): boolean {
    return this.closed;
  }
}
