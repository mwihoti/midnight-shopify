/**
 * Privacy credentials repository (M5 design, docs/M5_DESIGN.md). A buyer's optional Midnight
 * credential claim (plan section 6 step 7: "separate from order delivery; payment success does
 * not depend on wallet installation or proof-server uptime") follows the state machine in
 * `@veilcommerce/shared`'s `CREDENTIAL_TRANSITIONS`:
 *
 *   unclaimed -> issuing -> active (issued) | issue_failed (retry -> issuing)
 *   active -> revoked
 *
 * Every write below is guarded by a `WHERE status IN (...)` clause restricting it to the rows'
 * allowed SOURCE states, not a read-then-write race (the exact convention
 * `entitlementsRepository.revokeForOrderItems` and `ordersRepository.transition` already use) -
 * two concurrent worker attempts for the same credential can both run, and at most one of them
 * moves the row.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { ServiceScope } from '../client.js';
import { privacyCredentials } from '../schema/index.js';
import { outboxRepository } from './outbox.js';

export type PrivacyCredentialRow = typeof privacyCredentials.$inferSelect;
export type PrivacyCredentialStatus = PrivacyCredentialRow['status'];

/**
 * Create the one credential row an entitlement may ever have. `onConflictDoNothing` on
 * `privacy_credentials_entitlement_id_unique` is the idempotency guarantee: a retried claim creates
 * nothing and the FIRST commitment and holder key win (`claimForEntitlement` reports the conflict).
 */
async function createForEntitlement(
  scope: ServiceScope,
  storeId: string,
  entitlementId: string,
  claim: ClaimInput,
): Promise<{ row: PrivacyCredentialRow; created: boolean }> {
  const inserted = await scope.tx
    .insert(privacyCredentials)
    .values({
      storeId,
      entitlementId,
      commitment: claim.commitment,
      holderPublicKey: claim.holderPublicKey,
    })
    .onConflictDoNothing()
    .returning({ id: privacyCredentials.id });
  const row = await getByEntitlementId(scope, storeId, entitlementId);
  if (!row) {
    throw new Error(
      `privacyCredentials: row for entitlement ${entitlementId} vanished immediately after insert`,
    );
  }
  return { row, created: inserted.length > 0 };
}

export interface ClaimInput {
  readonly commitment: string;
  readonly holderPublicKey: string;
}

export interface ClaimResult {
  readonly row: PrivacyCredentialRow;
  /** False when an earlier claim already created the row. */
  readonly created: boolean;
  /** True when the earlier claim used a different commitment or holder key. */
  readonly conflict: boolean;
}

/**
 * The buyer-facing claim entry point (docs/M5_DESIGN.md §5): creates the credential row and enqueues
 * the `issue_credential` outbox job in the SAME transaction, and only when this call created the row,
 * so a row never exists without a matching hand-off to the worker. A repeated claim with the same
 * commitment and holder key returns the existing row; any other repeat reports `conflict`.
 */
async function claimForEntitlement(
  scope: ServiceScope,
  storeId: string,
  entitlementId: string,
  claim: ClaimInput,
): Promise<ClaimResult> {
  const { row, created } = await createForEntitlement(scope, storeId, entitlementId, claim);
  const conflict =
    row.commitment !== claim.commitment || row.holderPublicKey !== claim.holderPublicKey;
  if (created) {
    await outboxRepository.enqueue(scope, {
      storeId,
      eventId: row.id,
      type: 'issue_credential',
      dedupeKey: `issue_credential/${row.id}`,
      payload: { type: 'issue_credential', storeId, credentialId: row.id, entitlementId },
    });
  }
  return { row, created, conflict };
}

async function getById(
  scope: ServiceScope,
  storeId: string,
  id: string,
): Promise<PrivacyCredentialRow | null> {
  const rows = await scope.tx
    .select()
    .from(privacyCredentials)
    .where(and(eq(privacyCredentials.storeId, storeId), eq(privacyCredentials.id, id)))
    .limit(1);
  return rows[0] ?? null;
}

async function getByEntitlementId(
  scope: ServiceScope,
  storeId: string,
  entitlementId: string,
): Promise<PrivacyCredentialRow | null> {
  const rows = await scope.tx
    .select()
    .from(privacyCredentials)
    .where(
      and(
        eq(privacyCredentials.storeId, storeId),
        eq(privacyCredentials.entitlementId, entitlementId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** First attempt (`unclaimed`) or a retry after a failed one (`issue_failed`) -> `issuing`. */
async function markIssuing(
  scope: ServiceScope,
  storeId: string,
  id: string,
): Promise<PrivacyCredentialRow | null> {
  const updated = await scope.tx
    .update(privacyCredentials)
    .set({ status: 'issuing' })
    .where(
      and(
        eq(privacyCredentials.storeId, storeId),
        eq(privacyCredentials.id, id),
        inArray(privacyCredentials.status, ['unclaimed', 'issue_failed']),
      ),
    )
    .returning();
  return updated[0] ?? null;
}

export interface MarkActiveInput {
  readonly contractAddress: string;
  readonly networkId: string;
  readonly issueTxRef: string | null;
  readonly issuedAt: Date;
}

/** The issuer confirmed issuance: `issuing` -> `active`. */
async function markActive(
  scope: ServiceScope,
  storeId: string,
  id: string,
  input: MarkActiveInput,
): Promise<PrivacyCredentialRow | null> {
  const updated = await scope.tx
    .update(privacyCredentials)
    .set({
      status: 'active',
      contractAddress: input.contractAddress,
      networkId: input.networkId,
      issueTxRef: input.issueTxRef,
      issuedAt: input.issuedAt,
      lastError: null,
    })
    .where(
      and(
        eq(privacyCredentials.storeId, storeId),
        eq(privacyCredentials.id, id),
        eq(privacyCredentials.status, 'issuing'),
      ),
    )
    .returning();
  return updated[0] ?? null;
}

/** The issuer call failed (not "unknown"; see docs/M5_DESIGN.md's reconcile-by-commitment rule): `issuing` -> `issue_failed`. */
async function markIssueFailed(
  scope: ServiceScope,
  storeId: string,
  id: string,
  input: { error: string },
): Promise<PrivacyCredentialRow | null> {
  const updated = await scope.tx
    .update(privacyCredentials)
    .set({
      status: 'issue_failed',
      lastError: input.error,
      attempts: sql`${privacyCredentials.attempts} + 1`,
    })
    .where(
      and(
        eq(privacyCredentials.storeId, storeId),
        eq(privacyCredentials.id, id),
        eq(privacyCredentials.status, 'issuing'),
      ),
    )
    .returning();
  return updated[0] ?? null;
}

export interface MarkRevokedInput {
  readonly revokeTxRef: string | null;
  readonly revokedAt: Date;
}

/** The issuer confirmed revocation: `active` -> `revoked`. */
async function markRevoked(
  scope: ServiceScope,
  storeId: string,
  id: string,
  input: MarkRevokedInput,
): Promise<PrivacyCredentialRow | null> {
  const updated = await scope.tx
    .update(privacyCredentials)
    .set({ status: 'revoked', revokeTxRef: input.revokeTxRef, revokedAt: input.revokedAt })
    .where(
      and(
        eq(privacyCredentials.storeId, storeId),
        eq(privacyCredentials.id, id),
        eq(privacyCredentials.status, 'active'),
      ),
    )
    .returning();
  return updated[0] ?? null;
}

export const privacyCredentialsRepository = {
  createForEntitlement,
  claimForEntitlement,
  getById,
  getByEntitlementId,
  markIssuing,
  markActive,
  markIssueFailed,
  markRevoked,
} as const;
