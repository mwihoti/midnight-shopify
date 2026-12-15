/**
 * Audit-event repository (M2, docs/M2_DESIGN.md section 5.3; closes M1 open item 5).
 *
 * M1 recorded store lifecycle changes through pino only. M2 writes them as `audit_events` rows, and
 * adds product and asset lifecycle rows, so the operator trail survives log rotation.
 *
 * Two entry points, one per scope, because `audit_events` is a tenant table:
 *   - `record(scope: StoreScope, …)`       - product and asset events. `store_id` comes from the
 *     scope, so a caller can never aim a row at another tenant, and `audit_events_tenant_isolation`
 *     is the backstop.
 *   - `recordForUser(scope: UserScope, …)` - store lifecycle events, which happen before any store
 *     scope exists (create, settings, publish). Under a user scope
 *     `veilcommerce_current_store_id()` is NULL, so the tenant policy would refuse the INSERT;
 *     `audit_events_org_member_insert` (drizzle/0006) permits exactly this row: `actor_id` must be
 *     the acting user and the store must belong to one of their organisations. The `storeId` /
 *     `orgId` passed here are read off a row the same scope has already authorised
 *     (`storesRepository.getForUser`), never off a request body.
 *
 * METADATA RULE (plan section 9, enforced by review not by code): redacted metadata only. Field
 * NAMES, status values and public slugs are fine; e-mail addresses, tokens, secrets, object keys,
 * content hashes and raw provider payloads are not. Nothing here is returned to a client.
 *
 * Failures are deliberately NOT swallowed: an audit row that cannot be written is a policy or
 * schema bug, and silently dropping it would make the trail untrustworthy exactly when it matters.
 */
import { sql } from 'drizzle-orm';

import type { ServiceScope, StoreScope, UserScope } from '../client.js';
import { type AUDIT_ACTOR_TYPES, auditEvents } from '../schema/index.js';

export type AuditEventRow = typeof auditEvents.$inferSelect;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

export interface RecordAuditEventInput {
  /** Dotted verb: `<resource>.<verb>`, e.g. `product.publish`, `asset.quarantine`. */
  action: string;
  /** Id of the affected row. Text, so it need not be a uuid. */
  resourceId?: string | null | undefined;
  /** Defaults to the segment of `action` before the first dot. */
  resourceType?: string | undefined;
  /** `users.id` of the verified caller, when one is known. Never client-supplied. */
  actorId?: string | null | undefined;
  /** Defaults to `user` when `actorId` is set, `system` otherwise (`service` for a ServiceScope). */
  actorType?: AuditActorType | undefined;
  /** REDACTED context only: field names, statuses, public slugs. Never values that are PII. */
  metadata?: Record<string, unknown> | undefined;
  /** Owning organisation, when the caller already has it. */
  orgId?: string | null | undefined;
  /** Keyed hash of the client IP, if the caller records one at all. */
  ipHash?: string | null | undefined;
}

/**
 * Who caused a mutation, for the audit row only. Mutating repository functions take this as an
 * optional trailing argument so the API can pass `requireUser(request)` straight through without
 * every input type growing identity fields. Omitting it records a `system` actor.
 */
export interface AuditActor {
  /** `users.id` of the verified caller. Never a client-supplied value. */
  userId?: string | null | undefined;
  /** Keyed hash of the client IP, when the caller records one. Never the raw address. */
  ipHash?: string | null | undefined;
}

/** `recordForUser` additionally names the store, which a `UserScope` does not carry. */
export interface RecordStoreAuditEventInput extends RecordAuditEventInput {
  /** Taken from a store row the same user scope has already authorised. Never from a request. */
  storeId: string;
  orgId?: string | null | undefined;
}

/**
 * `store.publish` / `store.unpublish` / `store.archive` / `store.restore` / `store.update` from a
 * status change, so stores and products describe the same move with the same verb. `archived ->
 * draft` is a restore, `published -> draft` an unpublish; they are different operator intents even
 * though the resulting status is the same.
 */
export function statusTransitionVerb(from: string, to: string): string {
  if (to === 'published') return 'publish';
  if (to === 'archived') return 'archive';
  if (to === 'draft') return from === 'archived' ? 'restore' : 'unpublish';
  return 'update';
}

function resourceTypeOf(input: RecordAuditEventInput): string {
  if (input.resourceType !== undefined) return input.resourceType;
  const [head] = input.action.split('.');
  return head !== undefined && head.length > 0 ? head : 'unknown';
}

function actorTypeOf(input: RecordAuditEventInput, fallback: AuditActorType): AuditActorType {
  if (input.actorType !== undefined) return input.actorType;
  return input.actorId ? 'user' : fallback;
}

async function insert(
  tx: StoreScope['tx'],
  values: typeof auditEvents.$inferInsert,
): Promise<AuditEventRow> {
  const rows = await tx.insert(auditEvents).values(values).returning();
  const row = rows[0];
  if (!row) throw new Error('audit_events insert returned no row');
  return row;
}

/**
 * Append a product / asset / store-scoped event. `store_id` is the scope's tenant id; the caller
 * cannot choose it.
 */
async function record(
  scope: StoreScope | ServiceScope,
  input: RecordAuditEventInput,
): Promise<AuditEventRow> {
  const storeId = 'storeId' in scope ? scope.storeId : null;
  return insert(scope.tx, {
    storeId,
    orgId: input.orgId ?? null,
    actorType: actorTypeOf(input, 'bypassesRls' in scope ? 'service' : 'system'),
    actorId: input.actorId ?? null,
    action: input.action,
    resourceType: resourceTypeOf(input),
    resourceId: input.resourceId ?? null,
    metadata: input.metadata ?? {},
    ipHash: input.ipHash ?? null,
  });
}

/**
 * Append a store lifecycle event from a user scope. `actor_id` is forced to the scope's user
 * because `audit_events_org_member_insert` requires it; passing someone else's id is refused by
 * RLS (42501) rather than silently accepted.
 *
 * Returns nothing, deliberately: `audit_events_org_member_insert` is INSERT-only, and
 * `INSERT … RETURNING` additionally needs a SELECT policy to pass on the new row - which under a
 * user scope it does not, because `audit_events_tenant_isolation` compares `store_id` against a
 * NULL `veilcommerce_current_store_id()`. Reading the trail back needs a store scope
 * (`listForStore`) or the service role. Widening the policy to make `RETURNING` work would hand
 * every organisation member read access to the whole trail for no caller that wants it.
 */
async function recordForUser(scope: UserScope, input: RecordStoreAuditEventInput): Promise<void> {
  await scope.tx.insert(auditEvents).values({
    storeId: input.storeId,
    orgId: input.orgId ?? null,
    actorType: input.actorType ?? 'user',
    actorId: scope.userId,
    action: input.action,
    resourceType: resourceTypeOf(input),
    resourceId: input.resourceId ?? null,
    metadata: input.metadata ?? {},
    ipHash: input.ipHash ?? null,
  });
}

/**
 * The scoped store's audit trail, newest first. Merchant-facing read; a public-catalogue scope is
 * not accepted and the service role is the only way to see platform (`store_id IS NULL`) rows.
 */
async function listForStore(
  scope: StoreScope,
  options: { limit?: number } = {},
): Promise<AuditEventRow[]> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  return scope.tx
    .select()
    .from(auditEvents)
    .where(sql`${auditEvents.storeId} = ${scope.storeId}`)
    .orderBy(sql`${auditEvents.createdAt} DESC, ${auditEvents.id} DESC`)
    .limit(limit);
}

export const auditEventsRepository = {
  record,
  recordForUser,
  listForStore,
} as const;
