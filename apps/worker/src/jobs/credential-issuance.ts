/**
 * Credential-issuance queue payloads (plan section 7).
 *
 * The worker never holds issuer keys. In M5 the processor calls apps/privacy-issuer over the
 * internal network with the credential id; the issuer loads the commitment, signs and submits.
 * Nothing here ever contains a holder secret, commitment opening or wallet seed.
 */
import { uuidSchema } from '@veilcommerce/shared';
import { z } from 'zod';

export const CREDENTIAL_JOB_TYPES = ['issue_credential', 'revoke_credential'] as const;
export type CredentialJobType = (typeof CREDENTIAL_JOB_TYPES)[number];

export const issueCredentialJobSchema = z.object({
  type: z.literal('issue_credential'),
  storeId: uuidSchema,
  credentialId: uuidSchema,
  entitlementId: uuidSchema,
});

export const revokeCredentialJobSchema = z.object({
  type: z.literal('revoke_credential'),
  storeId: uuidSchema,
  credentialId: uuidSchema,
  /** Only confirmed refunds/reversals may revoke (section 6 step 8); the reason is audited. */
  reason: z.enum(['refund_confirmed', 'chargeback_confirmed', 'operator_action']),
});

export const credentialJobSchema = z.discriminatedUnion('type', [
  issueCredentialJobSchema,
  revokeCredentialJobSchema,
]);

export type CredentialJob = z.infer<typeof credentialJobSchema>;

// ---------------------------------------------------------------------------
// Processors (M5 design, docs/M5_DESIGN.md §4). Each reconciles by commitment before ever calling
// the issuer a second time for the same credential (signer.ts's documented policy: a timeout
// between "sent" and "confirmed" leaves the outcome unknown, and only finding the commitment
// `absent` on the issuer permits a fresh `issue()`/`revoke()`), so a BullMQ retry after a crash or
// timeout can never double-submit - contrast `jobs/delivery.ts`'s processors, which are
// idempotent because retrying the SAME side effect is harmless; this one is idempotent because it
// checks before repeating the side effect at all.
// ---------------------------------------------------------------------------

import type { DbHandle } from '@veilcommerce/db';
import { privacyCredentialsRepository, withServiceScope } from '@veilcommerce/db';

import type { IssuerClient } from '../issuer-client.js';

export interface CredentialIssuanceJobDeps {
  readonly db: DbHandle;
  readonly issuer: IssuerClient;
  readonly clock?: (() => Date) | undefined;
}

export async function processIssueCredential(
  deps: CredentialIssuanceJobDeps,
  job: z.infer<typeof issueCredentialJobSchema>,
): Promise<void> {
  const clock = deps.clock ?? (() => new Date());
  const credential = await withServiceScope(deps.db, (scope) =>
    privacyCredentialsRepository.getById(scope, job.storeId, job.credentialId),
  );
  if (!credential) {
    throw new Error(
      `issue_credential: credential ${job.credentialId} not found for store ${job.storeId}`,
    );
  }
  if (credential.entitlementId !== job.entitlementId) {
    throw new Error(
      `issue_credential: credential ${job.credentialId} belongs to a different entitlement than the job payload`,
    );
  }
  if (credential.status === 'active' || credential.status === 'revoked') {
    return; // Already done; a retry after a previously SUCCEEDED attempt is a no-op.
  }
  const commitment = credential.commitment;
  if (!commitment) {
    throw new Error(`issue_credential: credential ${job.credentialId} has no commitment`);
  }

  if (credential.status === 'issuing' || credential.status === 'issue_failed') {
    const found = await deps.issuer.findByCommitment(commitment);
    if (found.state === 'unknown') {
      throw new Error(`issue_credential: issuer reconciliation is unknown: ${found.reason}`);
    }
    if (found.state === 'issued' || found.state === 'revoked') {
      const info = await deps.issuer.info();
      if (credential.status === 'issue_failed') {
        // markActive only accepts an `issuing` source row (docs/M5_DESIGN.md's transition
        // guards); replay the legal `issue_failed -> issuing` step before it, same as a fresh
        // attempt does below.
        await withServiceScope(deps.db, (scope) =>
          privacyCredentialsRepository.markIssuing(scope, job.storeId, job.credentialId),
        );
      }
      await withServiceScope(deps.db, (scope) =>
        privacyCredentialsRepository.markActive(scope, job.storeId, job.credentialId, {
          contractAddress: info.contractAddress ?? 'unknown',
          networkId: info.networkId,
          issueTxRef: found.txId ?? null,
          issuedAt: clock(),
        }),
      );
      if (found.state === 'revoked') {
        await withServiceScope(deps.db, (scope) =>
          privacyCredentialsRepository.markRevoked(scope, job.storeId, job.credentialId, {
            revokeTxRef: found.txId ?? null,
            revokedAt: clock(),
          }),
        );
      }
      return;
    }
    // found.state === 'absent': the earlier attempt never actually reached the issuer (or the
    // issuer's own ledger was reset); fall through to a fresh attempt below.
  }

  const marked = await withServiceScope(deps.db, (scope) =>
    privacyCredentialsRepository.markIssuing(scope, job.storeId, job.credentialId),
  );
  if (!marked) {
    return; // Another attempt already moved this row (e.g. to active) since we read it above.
  }

  try {
    const receipt = await deps.issuer.issue({
      storeId: job.storeId,
      credentialId: job.credentialId,
      commitment,
      issuanceId: job.credentialId,
    });
    await withServiceScope(deps.db, (scope) =>
      privacyCredentialsRepository.markActive(scope, job.storeId, job.credentialId, {
        contractAddress: receipt.contractAddress,
        networkId: receipt.networkId,
        issueTxRef: receipt.txId,
        issuedAt: clock(),
      }),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await withServiceScope(deps.db, (scope) =>
      privacyCredentialsRepository.markIssueFailed(scope, job.storeId, job.credentialId, {
        error: message,
      }),
    );
    throw error; // BullMQ retries; the next attempt re-enters above and reconciles first.
  }
}

export async function processRevokeCredential(
  deps: CredentialIssuanceJobDeps,
  job: z.infer<typeof revokeCredentialJobSchema>,
): Promise<void> {
  const clock = deps.clock ?? (() => new Date());
  const credential = await withServiceScope(deps.db, (scope) =>
    privacyCredentialsRepository.getById(scope, job.storeId, job.credentialId),
  );
  if (!credential) {
    throw new Error(
      `revoke_credential: credential ${job.credentialId} not found for store ${job.storeId}`,
    );
  }
  if (credential.status === 'revoked') {
    return; // Already done.
  }
  if (credential.status !== 'active') {
    // There is no "revoking" state (packages/shared's CREDENTIAL_TRANSITIONS): only an `active`
    // credential can be revoked. One was never issued, or a previous issue attempt is still in
    // flight - either way, revoking it now would be acting on a credential that is not actually
    // live yet.
    throw new Error(
      `revoke_credential: credential ${job.credentialId} is "${credential.status}", not "active"`,
    );
  }
  const commitment = credential.commitment;
  if (!commitment) {
    throw new Error(`revoke_credential: credential ${job.credentialId} has no commitment`);
  }

  const found = await deps.issuer.findByCommitment(commitment);
  if (found.state === 'unknown') {
    throw new Error(`revoke_credential: issuer reconciliation is unknown: ${found.reason}`);
  }
  if (found.state === 'revoked') {
    // A previous attempt's revoke DID land on the issuer; only our own DB write was never
    // confirmed. Record it now without resubmitting.
    await withServiceScope(deps.db, (scope) =>
      privacyCredentialsRepository.markRevoked(scope, job.storeId, job.credentialId, {
        revokeTxRef: found.txId ?? null,
        revokedAt: clock(),
      }),
    );
    return;
  }

  const receipt = await deps.issuer.revoke({
    storeId: job.storeId,
    credentialId: job.credentialId,
    commitment,
    reason: job.reason,
  });
  await withServiceScope(deps.db, (scope) =>
    privacyCredentialsRepository.markRevoked(scope, job.storeId, job.credentialId, {
      revokeTxRef: receipt.txId,
      revokedAt: clock(),
    }),
  );
}
