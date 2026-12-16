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
