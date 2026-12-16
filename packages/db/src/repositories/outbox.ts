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
      storeId: input.storeId,
      eventId: input.eventId,
      type: input.type,
      dedupeKey: input.dedupeKey,
      payload: input.payload,
    })
    .onConflictDoNothing();
}

export interface FetchDueOutboxJobsInput {
  now: Date;
  limit: number;
  /** Recorded on the claimed rows' `locked_by`, for operator visibility only. */
  lockedBy: string;
}

async function fetchDue(
  scope: ServiceScope,
  input: FetchDueOutboxJobsInput,
): Promise<OutboxJobRow[]> {
  const claimable = await scope.tx
    .select({ id: outboxJobs.id })
    .from(outboxJobs)
    .where(and(eq(outboxJobs.status, 'pending'), lte(outboxJobs.nextAttemptAt, input.now)))
    .orderBy(asc(outboxJobs.nextAttemptAt), asc(outboxJobs.id))
    .limit(input.limit)
    .for('update', { skipLocked: true });
  if (claimable.length === 0) return [];

  const ids = claimable.map((row) => row.id);
  await scope.tx
    .update(outboxJobs)
    .set({ status: 'processing', lockedAt: input.now, lockedBy: input.lockedBy })
    .where(inArray(outboxJobs.id, ids));

  return scope.tx.select().from(outboxJobs).where(inArray(outboxJobs.id, ids));
}

/** Enqueue attempt failed (e.g. Redis down); stays `pending` so the poller retries it itself. */
async function markRetry(
  scope: ServiceScope,
  id: string,
  input: { error: string; nextAttemptAt: Date },
): Promise<void> {
  await scope.tx
    .update(outboxJobs)
    .set({
      status: 'pending',
      attempts: sql`${outboxJobs.attempts} + 1`,
      nextAttemptAt: input.nextAttemptAt,
      lastError: input.error,
      lockedAt: null,
      lockedBy: null,
    })
    .where(eq(outboxJobs.id, id));
}

/** Enqueue attempts exhausted, or a poisoned payload. Never retried automatically. */
async function markParked(
  scope: ServiceScope,
  id: string,
  input: { error: string },
): Promise<void> {
  await scope.tx
    .update(outboxJobs)
    .set({
      status: 'dead',
      attempts: sql`${outboxJobs.attempts} + 1`,
      lastError: input.error,
      completedAt: new Date(),
    })
    .where(eq(outboxJobs.id, id));
}

/** The job itself finished successfully (called by the processor, not the poller - docs/M4_DESIGN.md §3). */
async function markSucceeded(scope: ServiceScope, id: string): Promise<void> {
  await scope.tx
    .update(outboxJobs)
    .set({ status: 'succeeded', completedAt: new Date(), lastError: null })
    .where(eq(outboxJobs.id, id));
}

/** The job exhausted BullMQ's own retry attempts (called from the `Worker`'s `'failed'` handler). */
async function markFailed(
  scope: ServiceScope,
  id: string,
  input: { error: string },
): Promise<void> {
  await scope.tx
    .update(outboxJobs)
    .set({ status: 'failed', completedAt: new Date(), lastError: input.error })
    .where(eq(outboxJobs.id, id));
}

export const outboxRepository = {
  enqueue,
  fetchDue,
  markRetry,
  markParked,
  markSucceeded,
  markFailed,
} as const;
