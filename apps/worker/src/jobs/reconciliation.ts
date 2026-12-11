/**
 * Reconciliation queue payloads (plan section 6 step 8: missed webhooks, stuck payment attempts,
 * uncertain chain submissions reconciled by commitment before resubmitting).
 */
import { uuidSchema } from '@veilcommerce/shared';
import { z } from 'zod';

export const RECONCILIATION_JOB_TYPES = ['reconcile_payment', 'reconcile_credential'] as const;
export type ReconciliationJobType = (typeof RECONCILIATION_JOB_TYPES)[number];

export const reconcilePaymentJobSchema = z.object({
  type: z.literal('reconcile_payment'),
  storeId: uuidSchema,
  paymentAttemptId: uuidSchema,
  reason: z.enum(['missed_webhook', 'stuck_pending', 'scheduled_sweep', 'operator_request']),
});

export const reconcileCredentialJobSchema = z.object({
  type: z.literal('reconcile_credential'),
  storeId: uuidSchema,
  credentialId: uuidSchema,
  /** Issuer-side submission the state of which is unknown (section 7: reconcile by commitment). */
  reason: z.enum(['uncertain_submission', 'scheduled_sweep', 'operator_request']),
});

export const reconciliationJobSchema = z.discriminatedUnion('type', [
  reconcilePaymentJobSchema,
  reconcileCredentialJobSchema,
]);

export type ReconciliationJob = z.infer<typeof reconciliationJobSchema>;
