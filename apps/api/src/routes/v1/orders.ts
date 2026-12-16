/**
 * Order read routes (M3 design, docs/BUILD_MVP_PLAN.md section 6). Writes to an order happen only
 * through checkout (`routes/v1/checkout.ts`) and, eventually, webhook ingress / the reconciliation
 * worker (M3, not yet written) - nothing here ever moves `orders.status`.
 *
 *   GET /v1/public/stores/:slug/orders/:orderId   200 CheckoutResultDto   buyer, no auth
 *   GET /v1/stores/:id/orders                      200 { items: MerchantOrderDto[], nextCursor }
 *   GET /v1/stores/:id/orders/:orderId             200 MerchantOrderDto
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
 * see is the byte-identical 404 of a missing order.
 */
import {
  ordersRepository,
  paymentAttemptsRepository,
  withServiceScope,
  withStoreScope,
} from '@veilcommerce/db';
import { AppError, ORDER_STATES, uuidSchema } from '@veilcommerce/shared';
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
