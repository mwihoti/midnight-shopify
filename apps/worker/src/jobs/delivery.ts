/**
 * Delivery queue payloads (plan section 6 step 6).
 *
 * Payloads carry identifiers only. Buyer e-mail addresses, magic-link tokens and signed URLs are
 * loaded or minted by the processor at run time from the database, so PII never sits in Redis
 * and a leaked queue dump exposes nothing personal.
 */
import { uuidSchema } from '@veilcommerce/shared';
import { z } from 'zod';

export const DELIVERY_JOB_TYPES = ['send_order_email', 'deliver_order'] as const;
export type DeliveryJobType = (typeof DELIVERY_JOB_TYPES)[number];

export const sendOrderEmailJobSchema = z.object({
  type: z.literal('send_order_email'),
  storeId: uuidSchema,
  orderId: uuidSchema,
  /** Which template to send; "receipt" is the default after settlement. */
  template: z.enum(['receipt', 'magic_link', 'refund_notice']).default('receipt'),
});

export const deliverOrderJobSchema = z.object({
  type: z.literal('deliver_order'),
  storeId: uuidSchema,
  orderId: uuidSchema,
  /** Entitlements created in the same transaction as the outbox row (section 6 step 5). */
  entitlementIds: z.array(uuidSchema).min(1).max(500),
});

export const deliveryJobSchema = z.discriminatedUnion('type', [
  sendOrderEmailJobSchema,
  deliverOrderJobSchema,
]);

export type DeliveryJob = z.infer<typeof deliveryJobSchema>;
