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
 * Creating an order calls out to a payment adapter and writes two rows; kept well below the global
 * 120/min so an anonymous buyer cannot spam invoice creation (per-route limits go in `config`, not
 * `schema` - M2 design §7.5).
 *
 * `max` is a function, not a plain number, because `@fastify/rate-limit`'s per-route `config` opens
 * a limiter bucket of its own that an instance-level `buildServer({ rateLimit })` override (used by
 * every integration suite to keep one test's traffic from rate-limiting the next assertion) cannot
 * reach - the two are independent buckets. `NODE_ENV === 'test'` is the same gate
 * `NON_DURABLE_STORAGE_REFUSED_REASON` already relaxes under elsewhere (`packages/config/src/env.ts`).
 */
export const CHECKOUT_RATE_LIMIT = {
  max: (request: FastifyRequest) => (request.server.env.NODE_ENV === 'test' ? 10_000 : 10),
  timeWindow: '1 minute',
} as const;

/** Invoice / order validity window. 30 minutes - the same default `HUSHH_INVOICE_TTL_SECONDS` ships. */
const CHECKOUT_INVOICE_TTL_SECONDS = 1800;

const checkoutParamsSchema = z.object({ slug: z.string().min(1).max(128) });

/** USDC settles at 6 decimals; a store's `priceMinor` is ISO 4217 minor units (2 decimals for USD). */
function usdMinorToUsdcBaseUnits(totalMinor: bigint): bigint {
  return totalMinor * 10_000n;
}

const USDC_NETWORK_BY_PROVIDER: Partial<Record<PaymentProviderIdLiteral, string>> = {
  fake: 'fake-simulation',
  'request-network': REQUEST_NETWORK_SEPOLIA_NETWORK,
  'onchain-watcher': ONCHAIN_WATCHER_BASE_SEPOLIA_NETWORK,
};

/**
 * The asset/network/amount the buyer must pay, before the adapter is ever called. `hushh` quotes
 * its own amount from the merchant's rate (see file header); every other implemented provider
 * settles USDC 1:1 with a USD-priced store and refuses any other store currency.
 */
function resolveExpectedAmount(
  provider: PaymentProviderIdLiteral,
  store: Pick<PublicStoreRow, 'currency'>,
  totalMinor: bigint,
  env: Parameters<typeof hushhNetworkFromEnv>[0],
): AssetAmount {
  if (provider === 'hushh') {
    const network = hushhNetworkFromEnv(env);
    return {
      asset: NIGHT_ASSET,
      network: midnightNetworkString(network.networkId),
      amountBaseUnits: 0n,
      decimals: NIGHT_DECIMALS,
    };
  }
  const network = USDC_NETWORK_BY_PROVIDER[provider];
  if (network === undefined) {
    throw AppError.notImplemented(`checkout with provider "${provider}"`, 'M3+');
  }
  if (store.currency !== 'USD') {
    throw new AppError('NOT_IMPLEMENTED', `${provider} settles USD stores only in M3`, {
      details: { milestone: 'M4', field: 'currency' },
    });
  }
  return {
    asset: 'USDC',
    network,
    amountBaseUnits: usdMinorToUsdcBaseUnits(totalMinor),
    decimals: 6,
  };
}

export const checkoutRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/public/stores/:slug/checkout',
    {
      config: { rateLimit: CHECKOUT_RATE_LIMIT },
      schema: {
        params: checkoutParamsSchema,
        body: checkoutBodySchema,
        response: { 201: checkoutResultDtoSchema },
      },
    },
    async (request, reply) => {
      const body = request.body;
      if (body.storeSlug !== request.params.slug) {
        throw new AppError('VALIDATION_FAILED', 'the cart belongs to a different store', {
          details: {
            issues: [{ path: '/storeSlug', message: 'the cart belongs to a different store' }],
          },
        });
      }
      const store = await resolvePublishedStore(app.db, request.params.slug);

      // Idempotent retry: the same key always returns the pair created on the first call, never a
      // second order or invoice. Only `checkout` ever creates the first (and, in M3, only) attempt
      // for an order, so the oldest attempt IS the one this call originally produced.
      const retried = await withServiceScope(app.db, async (scope) => {
        const order = await ordersRepository.getByIdempotencyKey(
          scope,
          store.id,
          body.idempotencyKey,
        );
        if (!order) return null;
        const attempts = await paymentAttemptsRepository.listForOrder(scope, store.id, order.id);
        const attempt = attempts[0];
        if (!attempt) throw new Error('checkout: order has no payment attempt');
        if (attempt.provider !== body.provider) {
          throw new AppError(
            'IDEMPOTENCY_CONFLICT',
            'idempotencyKey was already used with a different payment provider',
          );
        }
        return { order, attempt };
      });
      if (retried) {
        return reply.status(201).send({
          order: toOrderDto(retried.order),
          paymentAttempt: toPaymentAttemptDto(retried.attempt),
          // A newly created or just-retried order is never already `fulfilled` (docs/
          // M4_DESIGN.md §8): nothing to mint yet.
          downloads: [],
          entitlements: [],
        });
      }

      const slugs = body.lines.map((line) => line.productSlug);
      const rows = await withServiceScope(app.db, (scope) =>
        checkoutCatalogRepository.resolveLines(scope, store.id, slugs),
      );
      const bySlug = new Map(rows.map((row) => [row.slug, row]));

      const lines: CartLineInput[] = body.lines.map((line) => {
        const row = bySlug.get(line.productSlug);
        if (!row) throw productNotFound();
        return {
          productId: row.slug,
          storeId: store.id,
          unitPriceMinor: row.priceMinor,
          currency: row.currency,
          quantity: line.quantity,
          // `checkoutCatalogRepository.resolveLines` hard-codes `status = 'published'` in SQL.
          published: true,
        };
      });
      let total;
      try {
        total = computeCartTotal(store.id, store.currency, lines);
      } catch (error) {
        throw cartQuoteFailure(error);
      }

      const items: NewOrderLineInput[] = body.lines.map((line) => {
        // Already validated above while building `lines`.
        const row = bySlug.get(line.productSlug) as NonNullable<ReturnType<typeof bySlug.get>>;
        return {
          productId: row.id,
          assetVersion: row.assetVersion,
          quantity: line.quantity,
          titleSnapshot: row.title,
          unitPriceMinorSnapshot: row.priceMinor,
          currencySnapshot: row.currency,
        };
      });

      let account: PaymentAccountRow | null = null;
      if (body.provider !== 'fake') {
        account = await withServiceScope(app.db, (scope) =>
          paymentAccountsRepository.getActiveForProviderService(scope, store.id, body.provider),
        );
        if (!account) {
          throw paymentAdapterUnavailable({
            configured: false,
            provider: body.provider,
            reason: 'no active payment account for this store',
          });
        }
      }

      const resolved = resolvePaymentAdapter(body.provider, { env: app.env, db: app.db, account });
      const adapter = requirePaymentAdapter(resolved);
      const accountRef = account ? account.externalAccountRef : store.id;
      const expected = resolveExpectedAmount(body.provider, store, total.totalMinor, app.env);

      const orderId = randomUUID();
      const paymentAttemptId = randomUUID();
      const requestedExpiresAt = new Date(Date.now() + CHECKOUT_INVOICE_TTL_SECONDS * 1000);

      const invoice = await adapter.createInvoice(
        {
          accountRef,
          orderId,
          paymentAttemptId,
          priceCurrency: store.currency,
          priceAmountMinor: total.totalMinor,
          expected,
          expiresAt: requestedExpiresAt,
          returnUrl: body.returnUrl,
          cancelUrl: body.cancelUrl,
        },
        body.idempotencyKey,
      );

      const encryptionKey = requireSecretEncryptionKey(app.env);
      const providerDataEnvelope: PaymentAttemptProviderDataEnvelope = {
        internal: invoice.providerData ?? null,
        payTo: invoice.payTo
          ? {
              address: invoice.payTo.address,
              asset: invoice.payTo.asset,
              network: invoice.payTo.network,
              amountBaseUnits: invoice.payTo.amountBaseUnits.toString(),
            }
          : null,
        payInstructions: invoice.payInstructions ?? null,
      };

      const created = await withServiceScope(app.db, async (scope) => {
        const order = await ordersRepository.create(scope, store.id, {
          id: orderId,
          customerEmailEncrypted: sealSecret(body.customerEmail, encryptionKey),
          customerEmailHash: hmacHex(body.customerEmail.toLowerCase(), encryptionKey),
          totalMinor: total.totalMinor,
          currency: total.currency,
          idempotencyKey: body.idempotencyKey,
          expiresAt: invoice.expiresAt,
          items,
        });
        const attempt = await paymentAttemptsRepository.create(scope, store.id, {
          id: paymentAttemptId,
          orderId: order.id,
          paymentAccountId: account?.id ?? null,
          provider: body.provider,
          providerInvoiceId: invoice.providerInvoiceId,
          // `payment_attempts.expected_amount` is `numeric(38,18)`: it stores a DECIMAL amount, not
          // raw base units (`formatStoredAssetAmount` divides by `10 ** decimals`) - see
          // `@veilcommerce/commerce/asset-amount.ts`'s file header and `toPaymentAttemptDto`, which
          // reverses this with `parseStoredAssetAmount` on every read.
          expectedAmount: formatStoredAssetAmount(invoice.expected),
          asset: invoice.expected.asset,
          network: invoice.expected.network,
          idempotencyKey: body.idempotencyKey,
          checkoutUrl: invoice.hostedUrl ?? null,
          // `PaymentAttemptProviderDataEnvelope` has no index signature (it's a precise shape, not a
          // bag of fields); `provider_data` is declared `Record<string, unknown>` because every
          // OTHER provider's envelope is a different shape. The cast is the documented envelope
          // convention itself (`lib/dto.ts`), not an escape from it.
          providerData: providerDataEnvelope as unknown as Record<string, unknown>,
          expiresAt: invoice.expiresAt,
        });
        return { order, attempt };
      });

      request.log.info(
        { storeId: store.id, orderId: created.order.id, provider: body.provider },
        'checkout created',
      );
      return reply.status(201).send({
        order: toOrderDto(created.order),
        paymentAttempt: toPaymentAttemptDto(created.attempt),
        downloads: [],
        entitlements: [],
      });
    },
  );
};
