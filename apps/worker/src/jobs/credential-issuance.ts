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
