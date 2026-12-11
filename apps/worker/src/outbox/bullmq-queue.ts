/**
 * `QueuePort` backed by a real BullMQ `Queue`. This is the only file in the poller path that
 * touches BullMQ, so everything else stays unit-testable with `InMemoryQueue`.
 */
import { Queue, type ConnectionOptions } from 'bullmq';

import type { EnqueueOptions, EnqueueResult, QueueName, QueuePort } from '../queues.js';

export interface BullmqQueueOptions {
  readonly connection: ConnectionOptions;
  /** Keep completed/failed jobs around for this long so dedupe-by-jobId covers late duplicates. */
  readonly completedRetentionSeconds?: number;
  readonly failedRetentionSeconds?: number;
}

export class BullmqQueue implements QueuePort {
  readonly queue: Queue;

  constructor(
    readonly name: QueueName,
    options: BullmqQueueOptions,
  ) {
    this.queue = new Queue(name, {
      connection: options.connection,
      defaultJobOptions: {
        removeOnComplete: { age: options.completedRetentionSeconds ?? 24 * 60 * 60, count: 10_000 },
        removeOnFail: { age: options.failedRetentionSeconds ?? 7 * 24 * 60 * 60 },
      },
    });
  }

  async add(jobName: string, data: unknown, options: EnqueueOptions): Promise<EnqueueResult> {
    // BullMQ enforces jobId uniqueness atomically inside its Lua script and returns the existing
    // job without creating new work. The pre-check only lets us *report* the dedupe hit; a race
    // between the check and the add is still safe.
    const existing = await this.queue.getJob(options.jobId);
    if (existing !== undefined) {
      return { jobId: options.jobId, duplicate: true };
    }
    const job = await this.queue.add(jobName, data, {
      jobId: options.jobId,
      attempts: options.attempts,
      backoff: { type: options.backoff.type, delay: options.backoff.delay },
    });
    return { jobId: job.id ?? options.jobId, duplicate: false };
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}
