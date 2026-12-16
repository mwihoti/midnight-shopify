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

// ---------------------------------------------------------------------------
// Processors (M4 design, docs/M4_DESIGN.md §4). Each is idempotent by construction - re-running it
// after a partial failure (a BullMQ retry) never duplicates a STATE change; at most it mints one
// extra, harmless download token (see the `deliverOrder` comment below).
// ---------------------------------------------------------------------------

import type { DbHandle } from '@veilcommerce/db';
import {
  downloadTokensRepository,
  entitlementsRepository,
  ordersRepository,
  withServiceScope,
} from '@veilcommerce/db';
import type { EmailAdapter } from '@veilcommerce/email';
import { magicLinkEmail, receiptEmail } from '@veilcommerce/email';
import { AppError, openSecret } from '@veilcommerce/shared';

export interface DeliveryJobDeps {
  db: DbHandle;
  email: EmailAdapter;
  /**
   * `SECRET_ENCRYPTION_KEY`; required to open `orders.customer_email_encrypted`. Optional here, not
   * at worker boot: an unset key must fail only the jobs that need it (this queue), the same
   * lazy-failure shape `apps/api/src/lib/secrets.ts`'s `requireSecretEncryptionKey` already uses
   * for routes, rather than refusing to start the whole process over unrelated email config.
   */
  secretEncryptionKey: string | undefined;
  /** `APP_BASE_URL`, no trailing slash. */
  appBaseUrl: string;
  clock?: (() => Date) | undefined;
}

function requireSecretEncryptionKey(deps: Pick<DeliveryJobDeps, 'secretEncryptionKey'>): string {
  if (!deps.secretEncryptionKey) {
    throw new AppError(
      'UPSTREAM_UNAVAILABLE',
      'SECRET_ENCRYPTION_KEY is not set; cannot open the buyer e-mail for delivery',
    );
  }
  return deps.secretEncryptionKey;
}

export async function processSendOrderEmail(
  deps: DeliveryJobDeps,
  job: z.infer<typeof sendOrderEmailJobSchema>,
): Promise<void> {
  const { order, items } = await withServiceScope(deps.db, async (scope) => {
    const foundOrder = await ordersRepository.getPublic(scope, job.storeId, job.orderId);
    if (!foundOrder) {
      throw new Error(`send_order_email: order ${job.orderId} not found for store ${job.storeId}`);
    }
    const foundItems = await ordersRepository.getItemsForOrder(scope, job.orderId, job.storeId);
    return { order: foundOrder, items: foundItems };
  });

  const to = openSecret(order.customerEmailEncrypted, requireSecretEncryptionKey(deps));
  const { subject, text } = receiptEmail({
    orderId: order.id,
    totalMinor: order.totalMinor,
    currency: order.currency,
    items: items.map((item) => ({
      titleSnapshot: item.titleSnapshot,
      quantity: item.quantity,
      unitPriceMinorSnapshot: item.unitPriceMinorSnapshot,
      currencySnapshot: item.currencySnapshot,
    })),
  });
  await deps.email.send({ to, subject, text });
}

/**
 * Fulfils the order: mints one fresh download token per entitlement (never reuses one - the raw
 * bearer secret is never stored, so a retry cannot "find" an earlier one, only mint another
 * independently-expiring, harmless token; docs/M4_DESIGN.md §4), sends the magic-link e-mail, then
 * transitions the order to `fulfilled` - a no-op if a previous attempt already got this far
 * (`ordersRepository.transition`'s existing M3 behaviour), which is what makes a retry after a
 * partial failure safe to simply re-run in full.
 */
export async function processDeliverOrder(
  deps: DeliveryJobDeps,
  job: z.infer<typeof deliverOrderJobSchema>,
): Promise<void> {
  const clock = deps.clock ?? (() => new Date());
  const { order, links } = await withServiceScope(deps.db, async (scope) => {
    const foundOrder = await ordersRepository.getPublic(scope, job.storeId, job.orderId);
    if (!foundOrder) {
      throw new Error(`deliver_order: order ${job.orderId} not found for store ${job.storeId}`);
    }
    const found = await entitlementsRepository.listByIds(scope, job.storeId, job.entitlementIds);
    const links = [];
    for (const entitlement of found) {
      if (entitlement.state !== 'active') continue;
      const asset = await entitlementsRepository.resolveSoldAsset(
        scope,
        job.storeId,
        entitlement.orderItemId,
      );
      const { rawToken } = await downloadTokensRepository.mint(scope, job.storeId, {
        entitlementId: entitlement.id,
        clock,
      });
      links.push({
        fileName: asset?.fileName ?? 'your file',
        url: `${deps.appBaseUrl}/downloads/${rawToken}`,
      });
    }
    return { order: foundOrder, links };
  });

  if (links.length > 0) {
    const to = openSecret(order.customerEmailEncrypted, requireSecretEncryptionKey(deps));
    const { subject, text } = magicLinkEmail({ orderId: order.id, links });
    await deps.email.send({ to, subject, text });
  }

  await withServiceScope(deps.db, (scope) =>
    ordersRepository.transition(scope, job.orderId, 'fulfilled', {}, job.storeId),
  );
}
