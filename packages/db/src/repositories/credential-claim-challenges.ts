/**
 * Server-issued claim challenges (THREAT_MODEL T11): one-time nonces the holder signs over when
 * claiming a credential, so a claim signature is bound to this server and this moment instead of
 * only to caller-chosen values. `consume` is the single state transition and is guarded by
 * `WHERE consumed_at IS NULL AND deadline > now`, so two racing claims cannot both spend one and an
 * expired nonce is spent by nobody.
 */
import { and, eq, gt, isNull } from 'drizzle-orm';

import type { ServiceScope } from '../client.js';
import { credentialClaimChallenges } from '../schema/index.js';

export type CredentialClaimChallengeRow = typeof credentialClaimChallenges.$inferSelect;

export interface CreateClaimChallengeInput {
  /** 32 random bytes, lowercase hex. */
  readonly challenge: string;
  readonly deadline: Date;
}

async function create(
  scope: ServiceScope,
  storeId: string,
  entitlementId: string,
  input: CreateClaimChallengeInput,
): Promise<CredentialClaimChallengeRow> {
  const rows = await scope.tx
    .insert(credentialClaimChallenges)
    .values({ storeId, entitlementId, ...input })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('credentialClaimChallenges: insert returned no row');
  return row;
}

/**
 * Spend the nonce: `null` when it does not exist for this (store, entitlement), was already
 * consumed, or expired - the caller cannot tell which, and answers one uniform 400.
 */
async function consume(
  scope: ServiceScope,
  storeId: string,
  entitlementId: string,
  challenge: string,
  now: Date,
): Promise<CredentialClaimChallengeRow | null> {
  const updated = await scope.tx
    .update(credentialClaimChallenges)
    .set({ consumedAt: now })
    .where(
      and(
        eq(credentialClaimChallenges.storeId, storeId),
        eq(credentialClaimChallenges.entitlementId, entitlementId),
        eq(credentialClaimChallenges.challenge, challenge),
        isNull(credentialClaimChallenges.consumedAt),
        gt(credentialClaimChallenges.deadline, now),
      ),
    )
    .returning();
  return updated[0] ?? null;
}

export const credentialClaimChallengesRepository = {
  create,
  consume,
} as const;
