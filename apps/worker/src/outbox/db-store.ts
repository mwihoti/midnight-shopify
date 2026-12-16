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
