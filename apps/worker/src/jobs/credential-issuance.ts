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
import {
  auditEventsRepository,
  privacyCredentialsRepository,
  withServiceScope,
} from '@veilcommerce/db';
import type { Logger } from 'pino';

import type { IssuerClient } from '../issuer-client.js';

export interface CredentialIssuanceJobDeps {
  readonly db: DbHandle;
  readonly issuer: IssuerClient;
  readonly clock?: (() => Date) | undefined;
  /** When present, repeated-signing-failure alerts are also logged (worker wiring passes pino). */
  readonly logger?: Logger | undefined;
}

/**
 * THREAT_MODEL T7 ("alert on repeated signing failures"): once this many `issue()` calls for one
 * credential have failed (`privacy_credentials.attempts`, incremented only by `markIssueFailed`),
 * every further failure appends a platform-level `audit_events` row and an error log with
 * `alert: 'issuer_signing_failures'` for the operator to page on. 3 = past the transient-blip
 * range of the 5s/10s exponential backoff but well before BullMQ's 8 attempts are exhausted.
 */
export const SIGNING_FAILURE_ALERT_THRESHOLD = 3;

interface SigningFailureAlert {
  readonly action: 'credential.issue_signing_failures' | 'credential.revoke_signing_failure';
  readonly storeId: string;
  readonly credentialId: string;
  /**
   * Issue path only (revoke has no such state): `privacy_credentials.attempts` when the signing
   * call itself failed, or the BullMQ attempt number when the issuer could not even be probed.
   */
  readonly attempts?: number | undefined;
}

/**
 * The alert itself: an error log the operator can page on plus a durable platform-level audit row
 * (`store_id` NULL under a ServiceScope, so only the service role reads it). Metadata stays
 * redacted - ids and counters only, never the raw issuer error (that already lives in
 * `privacy_credentials.last_error`). An audit-write failure is logged and swallowed so it cannot
 * mask the signing error the caller is about to rethrow.
 */
async function recordSigningFailureAlert(
  deps: CredentialIssuanceJobDeps,
  alert: SigningFailureAlert,
): Promise<void> {
  deps.logger?.error(
    { alert: 'issuer_signing_failures', ...alert },
    'repeated issuer signing failures (THREAT_MODEL T7); check the issuer service and its key backend',
  );
  try {
    await withServiceScope(deps.db, (scope) =>
      auditEventsRepository.record(scope, {
        action: alert.action,
        resourceType: 'privacy_credential',
        resourceId: alert.credentialId,
        metadata: {
          storeId: alert.storeId,
          ...(alert.attempts !== undefined
            ? { attempts: alert.attempts, threshold: SIGNING_FAILURE_ALERT_THRESHOLD }
            : {}),
        },
      }),
    );
  } catch (auditError) {
    deps.logger?.error(
      { err: auditError, credentialId: alert.credentialId },
      'failed to append the signing-failure audit event',
    );
  }
}

export async function processIssueCredential(
  deps: CredentialIssuanceJobDeps,
  job: z.infer<typeof issueCredentialJobSchema>,
  /**
   * This BullMQ attempt's 1-based number (worker wiring passes `max(job.attemptsMade, 1)`; BullMQ
   * versions disagree on whether `attemptsMade` includes the running attempt, which only shifts
   * the alert by one retry, never suppresses it). The probe alert below needs it because
   * `privacy_credentials.attempts` counts failed SIGNING calls only: when the issuer is fully
   * unreachable every retry dies in the reconciliation probe before `markIssueFailed` runs, the
   * counter pins at its old value and the threshold alert would otherwise never fire.
   */
  attempt = 1,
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
    let found;
    try {
      found = await deps.issuer.findByCommitment(commitment);
      if (found.state === 'unknown') {
        throw new Error(`issue_credential: issuer reconciliation is unknown: ${found.reason}`);
      }
    } catch (error) {
      // A fully unreachable issuer (process down, DNS, 401 from a bad internal token) dies HERE
      // on every retry, before the signing call whose catch increments `attempts` - so this
      // branch alerts on the job's own attempt number instead, or T7 would stay silent in
      // exactly the whole-service outage it exists for.
      if (attempt >= SIGNING_FAILURE_ALERT_THRESHOLD) {
        await recordSigningFailureAlert(deps, {
          action: 'credential.issue_signing_failures',
          storeId: job.storeId,
          credentialId: job.credentialId,
          attempts: attempt,
        });
      }
      throw error;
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
    const failed = await withServiceScope(deps.db, (scope) =>
      privacyCredentialsRepository.markIssueFailed(scope, job.storeId, job.credentialId, {
        error: message,
      }),
    );
    if (failed && failed.attempts >= SIGNING_FAILURE_ALERT_THRESHOLD) {
      await recordSigningFailureAlert(deps, {
        action: 'credential.issue_signing_failures',
        storeId: job.storeId,
        credentialId: job.credentialId,
        attempts: failed.attempts,
      });
    }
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

  let found;
  try {
    found = await deps.issuer.findByCommitment(commitment);
    if (found.state === 'unknown') {
      throw new Error(`revoke_credential: issuer reconciliation is unknown: ${found.reason}`);
    }
  } catch (error) {
    // Same alert as a failed revoke signing: a fully unreachable issuer dies here before
    // `issuer.revoke()` is ever called, and the credential the merchant believes revoked stays
    // provable (T7). Revoke has no attempts counter, so every failure alerts, same as below.
    await recordSigningFailureAlert(deps, {
      action: 'credential.revoke_signing_failure',
      storeId: job.storeId,
      credentialId: job.credentialId,
    });
    throw error;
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

  let receipt;
  try {
    receipt = await deps.issuer.revoke({
      storeId: job.storeId,
      credentialId: job.credentialId,
      commitment,
      reason: job.reason,
    });
  } catch (error) {
    // Revoke has no DB failure state (no `revoking` status, so no attempts counter); every failed
    // signing attempt is alerted individually - BullMQ caps them at 8, and a failed revoke leaves
    // an entitlement the merchant believes revoked still provable (T7's severity, docs/M5_DESIGN.md §6).
    await recordSigningFailureAlert(deps, {
      action: 'credential.revoke_signing_failure',
      storeId: job.storeId,
      credentialId: job.credentialId,
    });
    throw error;
  }
  await withServiceScope(deps.db, (scope) =>
    privacyCredentialsRepository.markRevoked(scope, job.storeId, job.credentialId, {
      revokeTxRef: receipt.txId,
      revokedAt: clock(),
    }),
  );
}
