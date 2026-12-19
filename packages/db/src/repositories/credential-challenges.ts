/**
 * Verifier challenges for a privacy credential (M5 design). A challenge moves
 * `issued -> verified` (the contract's `fulfilled` set holds its proof record) or
 * `issued -> expired` (its deadline passed first). Both transitions are guarded by
 * `WHERE status = 'issued'`, so a verified challenge can never be expired and an expired one can
 * never be verified, even when two requests race to settle it.
 */
import { and, eq } from 'drizzle-orm';

import type { ServiceScope } from '../client.js';
import { credentialChallenges } from '../schema/index.js';

export type CredentialChallengeRow = typeof credentialChallenges.$inferSelect;

export interface CreateChallengeInput {
  readonly credentialId: string;
  readonly challenge: string;
  readonly proofRecord: string;
  readonly epoch: number;
  readonly deadline: Date;
}

async function create(
  scope: ServiceScope,
  storeId: string,
  entitlementId: string,
  input: CreateChallengeInput,
): Promise<CredentialChallengeRow> {
  const rows = await scope.tx
    .insert(credentialChallenges)
    .values({ storeId, entitlementId, ...input })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('credentialChallenges: insert returned no row');
  return row;
}

async function getById(
  scope: ServiceScope,
  storeId: string,
  entitlementId: string,
  id: string,
): Promise<CredentialChallengeRow | null> {
  const rows = await scope.tx
    .select()
    .from(credentialChallenges)
    .where(
      and(
        eq(credentialChallenges.storeId, storeId),
        eq(credentialChallenges.entitlementId, entitlementId),
        eq(credentialChallenges.id, id),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function markVerified(
  scope: ServiceScope,
  storeId: string,
  id: string,
  verifiedAt: Date,
): Promise<CredentialChallengeRow | null> {
  const updated = await scope.tx
    .update(credentialChallenges)
    .set({ status: 'verified', verifiedAt, updatedAt: verifiedAt })
    .where(
      and(
        eq(credentialChallenges.storeId, storeId),
        eq(credentialChallenges.id, id),
        eq(credentialChallenges.status, 'issued'),
      ),
    )
    .returning();
  return updated[0] ?? null;
}

async function markExpired(
  scope: ServiceScope,
  storeId: string,
  id: string,
  now: Date,
): Promise<CredentialChallengeRow | null> {
  const updated = await scope.tx
    .update(credentialChallenges)
    .set({ status: 'expired', updatedAt: now })
    .where(
      and(
        eq(credentialChallenges.storeId, storeId),
        eq(credentialChallenges.id, id),
        eq(credentialChallenges.status, 'issued'),
      ),
    )
    .returning();
  return updated[0] ?? null;
}

export const credentialChallengesRepository = {
  create,
  getById,
  markVerified,
  markExpired,
} as const;
