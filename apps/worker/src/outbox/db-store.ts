/**
 * Real `OutboxStore` (M4 design, docs/M4_DESIGN.md §3). Adapts `@veilcommerce/db`'s
 * `outboxRepository` (a Drizzle repository, shaped around `ServiceScope`/`scope.tx`) to the
 * `OutboxStore` port `OutboxPoller` was already written against in M0. Kept in `apps/worker`
 * rather than `packages/db` so `@veilcommerce/db` never has to import this app's `queueForJobType`
 * / `JobType` to derive the `queue` field the port's `OutboxRecord` carries but the database row
 * does not.
 *
 * Replaces `InMemoryOutboxStore` (still used by `poller.test.ts` and kept as the M0 unit-test
 * double - its own file header already says so) in `apps/worker/src/index.ts`.
 */
import type { DbHandle } from '@veilcommerce/db';
import { outboxRepository, withServiceScope } from '@veilcommerce/db';

import { isJobType, queueForJobType } from '../jobs/index.js';
import type {
  AttemptOutcome,
  FetchDueJobsInput,
  MarkAttemptInput,
  OutboxRecord,
  OutboxStore,
} from './port.js';

export interface DbOutboxStoreOptions {
  /** Recorded on claimed rows' `locked_by`; purely for operator visibility. */
  workerId?: string | undefined;
}

export function createDbOutboxStore(db: DbHandle, options: DbOutboxStoreOptions = {}): OutboxStore {
  const lockedBy = options.workerId ?? `worker-${process.pid}`;

  async function fetchDueJobs(input: FetchDueJobsInput): Promise<OutboxRecord[]> {
    const rows = await withServiceScope(db, (scope) =>
      outboxRepository.fetchDue(scope, { now: input.now, limit: input.limit, lockedBy }),
    );
    const records: OutboxRecord[] = [];
    for (const row of rows) {
      // A row whose `type` is not a known job type cannot be routed to a queue; the poller's own
      // `parseJobPayload` check would park it a moment later anyway, but `queueForJobType` throws
      // on an unknown type, so this guard keeps `fetchDueJobs` itself from throwing.
      if (!isJobType(row.type)) continue;
      records.push({
        id: row.id,
        // `outbox_jobs` has no store scope for platform-level jobs (schema comment); the port
        // requires one, and every M4 job type is store-scoped, so this is never actually null in
        // practice for a row this store produces.
        storeId: row.storeId ?? '',
        queue: queueForJobType(row.type),
        type: row.type,
        dedupeKey: row.dedupeKey,
        payload: row.payload,
        attempts: row.attempts,
        availableAt: row.nextAttemptAt,
        createdAt: row.createdAt,
      });
    }
    return records;
  }

  async function markAttempt(input: MarkAttemptInput): Promise<void> {
    const { outcome } = input;
    await withServiceScope(db, async (scope) => {
      switch (outcome.kind) {
        case 'enqueued':
          // "Enqueued" only means BullMQ accepted the job; the processor marks `succeeded` /
          // `markFailed` marks `failed` later (docs/M4_DESIGN.md §3's outcome table). Nothing to do
          // here - the row is already `processing` from `fetchDue`'s own claim UPDATE.
          return;
        case 'retry':
          await outboxRepository.markRetry(scope, input.id, {
            error: outcome.error,
            nextAttemptAt: outcome.nextAttemptAt,
          });
          return;
        case 'parked':
          await outboxRepository.markParked(scope, input.id, { error: outcome.error });
          return;
      }
    });
  }

  return { fetchDueJobs, markAttempt };
}

export type { AttemptOutcome };
