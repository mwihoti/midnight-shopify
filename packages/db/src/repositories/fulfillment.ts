/**
 * Fulfilment orchestration (M4 design, docs/M4_DESIGN.md §2). `fulfillOrder` is the one function
 * every "an order just became paid" call site invokes - webhook ingress
 * (`apps/api/src/routes/v1/webhooks.ts`), the worker's reconciliation sweep
 * (`apps/worker/src/reconcile/payment-sweep.ts`), and the merchant exception-resolution route
 * (`apps/api/src/routes/v1/orders.ts`) - immediately after transitioning the order to `paid`,
 * inside the SAME transaction. It is safe to call more than once for the same order: both
 * `entitlementsRepository.createForOrder` and `outboxRepository.enqueue` rely on a unique-index
 * `onConflictDoNothing`, not on this function's caller promising never to call it twice.
 */
import type { ServiceScope } from '../client.js';
import { entitlementsRepository } from './entitlements.js';
import { ordersRepository } from './orders.js';
import { outboxRepository } from './outbox.js';

export interface FulfillOrderResult {
  entitlementIds: string[];
}

async function fulfillOrder(
  scope: ServiceScope,
  storeId: string,
  orderId: string,
): Promise<FulfillOrderResult | null> {
  const order = await ordersRepository.getPublic(scope, storeId, orderId);
  if (!order) return null;
  const items = await ordersRepository.getItemsForOrder(scope, orderId, storeId);

  const entitlements = await entitlementsRepository.createForOrder(
    scope,
    storeId,
    order.customerEmailHash,
    items.map((item) => ({ orderItemId: item.id, quantity: item.quantity })),
  );
  const entitlementIds = entitlements.map((row) => row.id);

  await outboxRepository.enqueue(scope, {
    storeId,
    eventId: orderId,
    type: 'send_order_email',
    dedupeKey: `send_order_email/${orderId}/receipt`,
    payload: { type: 'send_order_email', storeId, orderId, template: 'receipt' },
  });
  if (entitlementIds.length > 0) {
    await outboxRepository.enqueue(scope, {
      storeId,
      eventId: orderId,
      type: 'deliver_order',
      dedupeKey: `deliver_order/${orderId}`,
      payload: { type: 'deliver_order', storeId, orderId, entitlementIds },
    });
  }

  return { entitlementIds };
}

export const fulfillmentRepository = {
  fulfillOrder,
} as const;
