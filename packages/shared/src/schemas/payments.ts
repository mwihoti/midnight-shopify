/**
 * Checkout, payment-account and order schemas (M3 design, docs/M3_DESIGN.md).
 *
 * `PAYMENT_PROVIDER_IDS` is deliberately a literal duplicate of `PAYMENT_PROVIDER_KINDS`
 * (`packages/db/src/schema/enums.ts`) and of `PaymentProviderId` (`packages/payments/src/
 * adapter.ts`), for the same layering reason `MAX_CART_LINES` is duplicated in `cart.ts`:
 * `@veilcommerce/db` and `@veilcommerce/payments` both already depend on `@veilcommerce/shared`,
 * so importing either back here would be a cycle. All three are pinned equal by
 * `payments.test.ts`, `packages/db/src/index.test.ts` and `packages/payments/src/adapter.test.ts`.
 */
import { z } from 'zod';

import { emailSchema, idempotencyKeySchema, uuidSchema } from '../schemas.js';
import { cartQuoteBodySchema } from './cart.js';

/**
 * Order matches the Postgres `payment_provider` enum's actual append history (`fake`, `coinbase`,
 * `btcpay` from `0000_init.sql`; `hushh` appended by `0004_hushh_provider.sql`; the last two
 * appended by `0007_request_network_provider.sql`) - `ALTER TYPE ... ADD VALUE` can only append,
 * never reorder, so this array's order is cosmetic for every consumer except that migration
 * generator diff, which this keeps boring.
 */
export const PAYMENT_PROVIDER_IDS = [
  'fake',
  'coinbase',
  'btcpay',
  'hushh',
  'request-network',
  'onchain-watcher',
] as const;
export type PaymentProviderIdLiteral = (typeof PAYMENT_PROVIDER_IDS)[number];
export const paymentProviderIdSchema = z.enum(PAYMENT_PROVIDER_IDS);

/** Providers a buyer may select at checkout today (ADR-0007, ADR-0009); the rest are `planned`. */
export const CHECKOUT_PROVIDER_IDS = [
  'fake',
  'request-network',
  'onchain-watcher',
  'hushh',
] as const satisfies readonly PaymentProviderIdLiteral[];
export const checkoutProviderIdSchema = z.enum(CHECKOUT_PROVIDER_IDS);

const httpUrlSchema = z.url({ protocol: /^https?$/ }).max(2048);

/**
 * `POST /v1/public/stores/:slug/checkout`. Extends the M2 cart-quote body (plan section 6, step 1
 * and 2): the cart is re-priced exactly as `cart/quote` does, then an order snapshot and a
 * payment-provider invoice are created in one idempotent call.
 */
export const checkoutBodySchema = cartQuoteBodySchema.extend({
  customerEmail: emailSchema,
  /** Governs BOTH the order and its first payment attempt (`orders`/`payment_attempts` each have
   * their own `unique(store_id, idempotency_key)`); a retry with the same key returns the same
   * pair rather than creating a second order or a second invoice (plan section 6, step 2). */
  idempotencyKey: idempotencyKeySchema,
  /** The store must have an ACTIVE `payment_accounts` row for this provider; `fake` additionally
   * requires a non-production environment (ADR-0012's `createStorage` guard, same shape). */
  provider: checkoutProviderIdSchema,
  returnUrl: httpUrlSchema,
  cancelUrl: httpUrlSchema,
});
