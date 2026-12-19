/**
 * Order read/write routes (M3 design, docs/BUILD_MVP_PLAN.md section 6; exception/refund routes are
 * M4 design, docs/M4_DESIGN.md §6). Writes to `orders.status` otherwise happen only through checkout
 * (`routes/v1/checkout.ts`), webhook ingress and the reconciliation worker.
 *
 *   GET  /v1/public/stores/:slug/orders/:orderId        200 CheckoutResultDto   buyer, no auth
 *   GET  /v1/stores/:id/orders                           200 { items: MerchantOrderDto[], nextCursor }
 *   GET  /v1/stores/:id/orders/:orderId                  200 MerchantOrderDto
 *   POST /v1/stores/:id/orders/:orderId/exception        200 MerchantOrderDto   manager only
 *   POST /v1/stores/:id/orders/:orderId/refund           200 MerchantOrderDto   manager only
 *
 * The buyer route answers the SAME shape checkout's `201` does (`order` + `paymentAttempt`), not the
 * bare `OrderDto`: a buyer who reloads the pay page after a hosted-checkout redirect, or who closes
 * the tab mid-payment on a direct-pay provider, has no other way to see `payTo` / `payInstructions`
 * again. M3 ships exactly one payment attempt per order, so "the order's payment attempt" is
 * unambiguous; a future multi-attempt order (a declined hosted checkout retried with a new provider)
 * would make this the MOST RECENT attempt, which is why this always reads the last one, not the
 * first (contrast `routes/v1/checkout.ts`'s idempotent-retry branch, which reads the first on
 * purpose - that one is re-fetching what IT created).
 *
 * Merchant routes follow the exact same rules `routes/v1/products.ts` documents: the store id in the
 * path is re-resolved under the caller's own scope (`resolveStore`), and a store the caller cannot
 * see is the byte-identical 404 of a missing order. The two write routes then operate under
 * `withServiceScope` (not `withStoreScope`) with `store.id` passed explicitly, because they call
 * service-role-only repositories (`paymentAttemptsRepository.transition`,
 * `fulfillmentRepository.fulfillOrder`, `entitlementsRepository.revokeForOrderItems`) that a
 * `StoreScope` cannot - `resolveStore`/`assertManager` have already proven the caller may act on
 * this store before any of that runs.
 */
import {
  auditEventsRepository,
  downloadTokensRepository,
  entitlementsRepository,
  fulfillmentRepository,
  ordersRepository,
  paymentAttemptsRepository,
  withServiceScope,
  withStoreScope,
} from '@veilcommerce/db';
import { AppError, type DownloadLinkDto, ORDER_STATES, uuidSchema } from '@veilcommerce/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import {
  checkoutResultDtoSchema,
  merchantOrderListSchema,
  merchantOrderDtoSchema,
  toMerchantOrderDto,
  toOrderDto,
  toPaymentAttemptDto,
} from '../../lib/dto.js';
import { resolvePublishedStore } from './public-catalog.js';
import { paginationQueryShape } from './products.js';
import { requireUser } from '../../plugins/session.js';
import { assertManager, resolveStore } from '../../lib/store-scope.js';

const publicOrderParamsSchema = z.object({
  slug: z.string().min(1).max(128),
  orderId: uuidSchema,
});
const storeIdParamsSchema = z.object({ id: uuidSchema });
const storeOrderParamsSchema = storeIdParamsSchema.extend({ orderId: uuidSchema });
const orderListQuerySchema = z.object({
  status: z.enum(ORDER_STATES).optional(),
  ...paginationQueryShape,
});

/** Integer asset base units, decimal digits only - same convention as `AssetAmountDto.amountBaseUnits`. */
const assetBaseUnitsSchema = z.string().regex(/^\d+$/).min(1).max(64);

const exceptionBodySchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('confirm_paid'), settledAmount: assetBaseUnitsSchema }),
  z.object({ decision: z.literal('cancel') }),
]);

const refundBodySchema = z.object({
  action: z.enum(['request', 'confirm', 'reject']),
  note: z.string().trim().min(1).max(2000).optional(),
});

/** Same body for a missing order, another tenant's order and an order RLS hides. */
export function orderNotFound(): AppError {
  return new AppError('NOT_FOUND', 'order not found');
}

export const orderRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/public/stores/:slug/orders/:orderId',
    { schema: { params: publicOrderParamsSchema, response: { 200: checkoutResultDtoSchema } } },
    async (request) => {
      const store = await resolvePublishedStore(app.db, request.params.slug);
      const found = await withServiceScope(app.db, async (scope) => {
        const order = await ordersRepository.getPublic(scope, store.id, request.params.orderId);
        if (!order) return null;
        const attempts = await paymentAttemptsRepository.listForOrder(scope, store.id, order.id);
        const attempt = attempts[attempts.length - 1];
        if (!attempt) throw new Error('orders: order has no payment attempt');
        const downloads: DownloadLinkDto[] = [];
        const entitlementIds: string[] = [];
        if (order.status === 'fulfilled') {
          const orderItems = await ordersRepository.getItemsForOrder(scope, order.id, store.id);
          const entitlements = await entitlementsRepository.listByOrderItemIds(
            scope,
            store.id,
            orderItems.map((item) => item.id),
          );
          // A fresh token is minted on every call (docs/M4_DESIGN.md §4/§8): the raw bearer secret
          // is never stored, so there is no earlier token this could reuse.
          for (const entitlement of entitlements) {
            if (entitlement.state !== 'active') continue;
            entitlementIds.push(entitlement.id);
            const asset = await entitlementsRepository.resolveSoldAsset(
              scope,
              store.id,
              entitlement.orderItemId,
            );
            const { rawToken } = await downloadTokensRepository.mint(scope, store.id, {
              entitlementId: entitlement.id,
            });
            downloads.push({
              fileName: asset?.fileName ?? 'your file',
              url: `${app.env.APP_BASE_URL.replace(/\/+$/, '')}/downloads/${rawToken}`,
            });
          }
        }
        return { order, attempt, downloads, entitlementIds };
      });
      if (!found) throw orderNotFound();
      return {
        order: toOrderDto(found.order),
        paymentAttempt: toPaymentAttemptDto(found.attempt),
        downloads: found.downloads,
        entitlements: found.entitlementIds.map((id) => ({ id })),
      };
    },
  );

  app.get(
    '/stores/:id/orders',
    {
      schema: {
        params: storeIdParamsSchema,
        querystring: orderListQuerySchema,
        response: { 200: merchantOrderListSchema },
      },
    },
    async (request) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      const { status, limit, cursor } = request.query;
      const page = await withStoreScope(app.db, store.id, async (scope) => {
        const result = await ordersRepository.listForStore(scope, { status, limit, cursor });
        const items = [];
        // One extra query per order for its item count, bounded by `ORDER_PAGE_LIMIT_MAX` (100) -
        // acceptable for the M3 merchant dashboard; not worth a dedicated aggregate query yet.
        for (const order of result.items) {
          const orderItems = await ordersRepository.getItemsForOrder(scope, order.id);
          items.push(toMerchantOrderDto(order, orderItems.length));
        }
        return { items, nextCursor: result.nextCursor };
      });
      return page;
    },
  );

  app.get(
    '/stores/:id/orders/:orderId',
    { schema: { params: storeOrderParamsSchema, response: { 200: merchantOrderDtoSchema } } },
    async (request) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      const found = await withStoreScope(app.db, store.id, async (scope) => {
        const order = await ordersRepository.getByIdForStore(scope, request.params.orderId);
        if (!order) return null;
        const orderItems = await ordersRepository.getItemsForOrder(scope, order.id);
        return { order, itemCount: orderItems.length };
      });
      if (!found) throw orderNotFound();
      return toMerchantOrderDto(found.order, found.itemCount);
    },
  );

  app.post(
    '/stores/:id/orders/:orderId/exception',
    {
      schema: {
        params: storeOrderParamsSchema,
        body: exceptionBodySchema,
        response: { 200: merchantOrderDtoSchema },
      },
    },
    async (request) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      assertManager(store, 'resolve a payment exception');
      const body = request.body;
      const result = await withServiceScope(app.db, async (scope) => {
        const order = await ordersRepository.getPublic(scope, store.id, request.params.orderId);
        if (!order) return null;
        if (order.status !== 'payment_exception') {
          throw new AppError(
            'INVALID_STATE_TRANSITION',
            'only an order in payment_exception can be resolved this way',
            { details: { field: 'status', from: order.status } },
          );
        }
        const attempt = await paymentAttemptsRepository.getLatestForOrder(
          scope,
          store.id,
          order.id,
        );
        if (!attempt || attempt.status !== 'exception') {
          throw new AppError(
            'INVALID_STATE_TRANSITION',
            "the order's most recent payment attempt is not in exception",
          );
        }

        if (body.decision === 'confirm_paid') {
          // Explicit operator override (docs/M4_DESIGN.md §6, docs/THREAT_MODEL.md §8): the
          // automatic path (`decideSettlement`) already cannot reach `settled` on a mismatched
          // amount, so a human taking this action is asserting they checked the provider's own
          // dashboard/explorer themselves - `settledAmount` is required, never defaulted.
          await paymentAttemptsRepository.transition(
            scope,
            store.id,
            attempt.id,
            'settled',
            { settledAmount: body.settledAmount },
            { userId },
          );
          await auditEventsRepository.record(scope, {
            action: 'payment_attempt.settled',
            resourceId: attempt.id,
            actorId: userId,
            metadata: { operatorOverride: true, settledAmount: body.settledAmount },
          });
          await ordersRepository.transition(scope, order.id, 'paid', { userId }, store.id);
          await fulfillmentRepository.fulfillOrder(scope, store.id, order.id);
        } else {
          await paymentAttemptsRepository.transition(
            scope,
            store.id,
            attempt.id,
            'failed',
            {},
            { userId },
          );
          await ordersRepository.transition(scope, order.id, 'cancelled', { userId }, store.id);
        }

        const orderItems = await ordersRepository.getItemsForOrder(scope, order.id, store.id);
        const updated = await ordersRepository.getPublic(scope, store.id, order.id);
        if (!updated) throw new Error('orders: order vanished mid-transaction');
        return { order: updated, itemCount: orderItems.length };
      });
      if (!result) throw orderNotFound();
      return toMerchantOrderDto(result.order, result.itemCount);
    },
  );

  app.post(
    '/stores/:id/orders/:orderId/refund',
    {
      schema: {
        params: storeOrderParamsSchema,
        body: refundBodySchema,
        response: { 200: merchantOrderDtoSchema },
      },
    },
    async (request) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      assertManager(store, 'manage a refund');
      const body = request.body;
      const target =
        body.action === 'request'
          ? 'refund_pending'
          : body.action === 'confirm'
            ? 'refunded'
            : 'refund_rejected';
      const result = await withServiceScope(app.db, async (scope) => {
        const order = await ordersRepository.getPublic(scope, store.id, request.params.orderId);
        if (!order) return null;
        const updated = await ordersRepository.transitionRefund(
          scope,
          order.id,
          target,
          { userId },
          store.id,
        );
        if (!updated) throw new Error('orders: order vanished mid-transaction');
        const orderItems = await ordersRepository.getItemsForOrder(scope, order.id, store.id);
        if (body.action === 'confirm') {
          // Per the plan's non-custodial design, this route only RECORDS a refund the merchant
          // already executed off-platform - it moves no money itself (docs/M4_DESIGN.md §6).
          await entitlementsRepository.revokeForOrderItems(
            scope,
            store.id,
            orderItems.map((item) => item.id),
            'refund confirmed',
          );
        }
        return { order: updated, itemCount: orderItems.length };
      });
      if (!result) throw orderNotFound();
      return toMerchantOrderDto(result.order, result.itemCount);
    },
  );
};
