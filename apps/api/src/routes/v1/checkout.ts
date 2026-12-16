/**
 * Buyer checkout (M3 design, docs/BUILD_MVP_PLAN.md section 6, steps 1-2).
 *
 *   POST /v1/public/stores/:slug/checkout   201 CheckoutResultDto
 *
 * Mirrors `cart/quote` (`routes/v1/public-catalog.ts`) through pricing - same store/slug match
 * check, same `cartQuoteFailure` leak-nothing mapping - then goes further: it resolves the store's
 * ACTIVE payment account for the chosen provider, converts the priced total into the asset/network
 * that provider settles, calls the adapter's `createInvoice` (the one external side effect in this
 * route), and only then persists `orders` + `payment_attempts` atomically.
 *
 * Idempotency (plan section 6, step 2): `body.idempotencyKey` governs BOTH rows via their own
 * `unique(store_id, idempotency_key)`. A retry with the same key skips pricing and the adapter call
 * entirely and returns the pair already on record - never a second invoice. The `orderId` /
 * `paymentAttemptId` passed to the adapter are generated HERE, before either row exists: the adapter
 * call cannot run inside the transaction that creates them (it is a network call, possibly to a real
 * provider), so both ids are reserved client-side and the rows are inserted WITH them afterwards
 * (`NewOrderInput.id` / `NewPaymentAttemptInput.id`).
 *
 * USDC pricing (ADR-0007, `request-network.ts` / `onchain-watcher.ts` file headers): M3 ships USD
 * stores 1:1 with USDC (1 USD = 1.000000 USDC); any other store currency is `NOT_IMPLEMENTED` for
 * those two providers. `hushh` has no such restriction - it quotes NIGHT from the order's own
 * currency via the merchant's configured rate (`quoteNight`), so `expected.amountBaseUnits` is sent
 * as `0n` ("quote for me") and the adapter returns the real amount in its response.
 *
 * `fake` has no `payment_accounts` row (the schema comment on `payment_attempts.payment_account_id`:
 * "null only for the labelled fake simulation adapter"), so it needs an `accountRef` that is not a
 * provider account id. This route uses the store's own id - stable, requires no extra state, and
 * `routes/v1/webhooks.ts` (M3, not yet written) must use the same convention for the fake provider's
 * `:accountRef` path segment.
 */
import { randomUUID } from 'node:crypto';

import {
  checkoutCatalogRepository,
  ordersRepository,
  paymentAccountsRepository,
  paymentAttemptsRepository,
  withServiceScope,
  type NewOrderLineInput,
  type PaymentAccountRow,
  type PublicStoreRow,
} from '@veilcommerce/db';
import {
  type CartLineInput,
  computeCartTotal,
  formatStoredAssetAmount,
} from '@veilcommerce/commerce';
import {
  AppError,
  checkoutBodySchema,
  hmacHex,
  sealSecret,
  type PaymentProviderIdLiteral,
} from '@veilcommerce/shared';
import {
  ONCHAIN_WATCHER_BASE_SEPOLIA_NETWORK,
  REQUEST_NETWORK_SEPOLIA_NETWORK,
  type AssetAmount,
} from '@veilcommerce/payments';
import {
  hushhNetworkFromEnv,
  midnightNetworkString,
  NIGHT_ASSET,
  NIGHT_DECIMALS,
} from '@veilcommerce/payments-hushh/server';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import {
  checkoutResultDtoSchema,
  toOrderDto,
  toPaymentAttemptDto,
  type PaymentAttemptProviderDataEnvelope,
} from '../../lib/dto.js';
import { requireSecretEncryptionKey } from '../../lib/secrets.js';
import {
  paymentAdapterUnavailable,
  requirePaymentAdapter,
  resolvePaymentAdapter,
} from '../../payments.js';
import { cartQuoteFailure, resolvePublishedStore } from './public-catalog.js';
import { productNotFound } from './products.js';

/**
