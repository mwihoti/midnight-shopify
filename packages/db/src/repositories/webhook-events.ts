/**
 * Webhook-event repository (M3 design, docs/M3_DESIGN.md; plan section 6 step 3). The durable
 * dedupe ledger: a provider event id is written BEFORE the handler acknowledges with 2xx, so a
 * redelivery (every provider retries aggressively) is detected by a unique-constraint hit rather
 * than by racing the handler's own idempotency logic.
 *
 * Service-role only: webhook ingress runs before `storeId` is resolved (and even once resolved,
 * `storeId` is nullable here - `processingError` can legitimately be "account ref did not match any
 * store").
 */
import { and, eq, isNull } from 'drizzle-orm';

import type { ServiceScope } from '../client.js';
import { webhookEvents } from '../schema/index.js';

export type WebhookEventRow = typeof webhookEvents.$inferSelect;

export interface NewWebhookEventInput {
  provider: string;
  accountRef: string;
  eventId: string;
  storeId?: string | null | undefined;
  eventType: string;
  /** Lower-case hex SHA-256 of the raw body; the raw payload itself is not persisted. */
  payloadDigest: string;
}

export interface InsertWebhookEventResult {
  row: WebhookEventRow;
  /** True when `(provider, accountRef, eventId)` already existed - `row` is the EXISTING row. */
  duplicate: boolean;
}

/**
 * Insert-if-absent on `(provider, accountRef, eventId)`. A duplicate is not an error: the caller
 * acknowledges 2xx either way and takes no further action when `duplicate` is true (plan section 6
 * step 3: "duplicates return 2xx without side effects").
 *
 * Uses `onConflictDoNothing`, not a try/catch around a plain insert: `scope.tx` is a real Postgres
 * transaction, and a unique-violation error aborts it at the server - every statement after, even a
 * plain `SELECT` run from the `catch` block to fetch the existing row, would fail with "current
 * transaction is aborted" instead of returning it. `onConflictDoNothing` never raises that error, so
 * the fallback `SELECT` below runs in a transaction that is still healthy.
 */
async function insertIfAbsent(
  scope: ServiceScope,
  input: NewWebhookEventInput,
): Promise<InsertWebhookEventResult> {
  const rows = await scope.tx
    .insert(webhookEvents)
    .values({
      provider: input.provider as (typeof webhookEvents.$inferInsert)['provider'],
      accountRef: input.accountRef,
      eventId: input.eventId,
      storeId: input.storeId ?? null,
      eventType: input.eventType,
      payloadDigest: input.payloadDigest,
    })
    .onConflictDoNothing({
      target: [webhookEvents.provider, webhookEvents.accountRef, webhookEvents.eventId],
    })
    .returning();
  const row = rows[0];
  if (row) return { row, duplicate: false };

  const existing = await getByNaturalKey(scope, input.provider, input.accountRef, input.eventId);
  if (!existing)
    throw new Error('webhook_events insertIfAbsent: conflict but no existing row found');
  return { row: existing, duplicate: true };
}

async function getByNaturalKey(
  scope: ServiceScope,
  provider: string,
  accountRef: string,
  eventId: string,
): Promise<WebhookEventRow | null> {
  const rows = await scope.tx
    .select()
    .from(webhookEvents)
    .where(
      and(
        eq(webhookEvents.provider, provider as (typeof webhookEvents.$inferInsert)['provider']),
        eq(webhookEvents.accountRef, accountRef),
        eq(webhookEvents.eventId, eventId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** Mark the event handled. `error` null means success; a non-null value records why it was not. */
async function markProcessed(
  scope: ServiceScope,
  id: string,
  error: string | null = null,
): Promise<void> {
  await scope.tx
    .update(webhookEvents)
    .set({ processedAt: new Date(), processingError: error })
    .where(eq(webhookEvents.id, id));
}

/** Rows still unprocessed, oldest first - for a worker sweep that retries failed processing. */
async function listUnprocessed(scope: ServiceScope, limit = 100): Promise<WebhookEventRow[]> {
  return scope.tx
    .select()
    .from(webhookEvents)
    .where(isNull(webhookEvents.processedAt))
    .orderBy(webhookEvents.receivedAt)
    .limit(limit);
}

export const webhookEventsRepository = {
  insertIfAbsent,
  markProcessed,
  listUnprocessed,
} as const;
