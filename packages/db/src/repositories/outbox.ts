/**
 * Transactional outbox repository (M4 design, docs/M4_DESIGN.md §3). Replaces the M0
 * `InMemoryOutboxStore` simulation in `apps/worker`; `apps/worker/src/outbox/db-store.ts` adapts
 * this repository to the `OutboxStore` port the `OutboxPoller` (written in M0) already consumes.
 *
 * `fetchDue` claims rows with `SELECT ... FOR UPDATE SKIP LOCKED` before marking them
 * `processing`, entirely through drizzle's typed query builder - no raw `sql` fragment touches a
 * column or a `Date` here, the exact bug class `docs/M3_DESIGN.md §10` deviations 2-4 found three
 * times reconciling similar code.
 */
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';

import type { ServiceScope } from '../client.js';
import { outboxJobs } from '../schema/index.js';

export type OutboxJobRow = typeof outboxJobs.$inferSelect;
export type OutboxJobStatus = OutboxJobRow['status'];

export interface NewOutboxJobInput {
  storeId: string | null;
  eventId: string;
  type: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
}

/**
 * Insert, `onConflictDoNothing` on `outbox_jobs_dedupe_key_unique` - the actual "enqueue once"
 * guarantee (docs/M4_DESIGN.md §2): a second call with the same dedupe key enqueues nothing extra.
 */
async function enqueue(scope: ServiceScope, input: NewOutboxJobInput): Promise<void> {
  await scope.tx
    .insert(outboxJobs)
    .values({
