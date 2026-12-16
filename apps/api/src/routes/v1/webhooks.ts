/**
 * /v1/webhooks/* scope - payment provider ingress (plan section 6, step 3).
 *
 *   POST /v1/webhooks/:provider/:accountRef   200 { received: true }
 *
 * `:accountRef` is the provider's own account identifier, NOT a platform id (same value
 * `payment_accounts.external_account_ref` holds) - resolving it to a store is exactly what this
 * route does, before any tenant scope exists. `fake` has no `payment_accounts` row (schema comment
 * on `payment_attempts.payment_account_id`), so its `:accountRef` is the store id itself, the same
 * convention `routes/v1/checkout.ts` uses when it calls `createInvoice`.
 *
 * In order, per handler call:
 *   1. Resolve the `payment_accounts` row for `(provider, accountRef)` (skipped for `fake`, which
 *      has none) so `resolvePaymentAdapter` can build a correctly-scoped adapter instance.
 *   2. `adapter.verifyWebhook(rawBody, headers, accountRef)` - signature, account scope, replay
 *      window, all BEFORE anything is trusted. A chain-watched adapter (`hushh`, `onchain-watcher`)
 *      always rejects here with `PAYMENT_WEBHOOKS_UNSUPPORTED` (405): it has no webhooks at all.
 *   3. Look up the `payment_attempts` row by `(provider, providerInvoiceId)` - globally unique, so
 *      no `storeId` is needed to find it (plan section 6, step 3). This is also where `storeId`
 *      itself comes from for everything downstream; it is never taken from the path or a header.
 *   4. `webhookEventsRepository.insertIfAbsent` durably records the event BEFORE any state changes
 *      - a redelivery is caught by the unique constraint and acknowledged with NO side effects
 *      (plan section 6 step 3: "duplicates return 2xx without side effects" - this is also half of
 *      the M3 acceptance gate: "duplicate webhooks ... cannot fulfill").
 *   5. `decideSettlement` (`@veilcommerce/commerce`) turns the verified report into a transition,
 *      applied through `paymentAttemptsRepository.transition` / `ordersRepository.transition`, which
 *      re-enforce the same guard. This is the other half of the acceptance gate: an amount that does
 *      not exactly match `expected` can only ever reach `exception`, never `settled`.
 *
 * Every outcome - matched and settled, matched and an exception, no matching attempt, a duplicate -
 * still acknowledges `200`: a provider that gets anything else retries, and none of those outcomes
 * would change on a retry. Only an unverifiable signature (401) or a misconfigured provider (503)
 * answers with an error, both before step 4 ever durably records anything.
 */
import {
  fulfillmentRepository,
  ordersRepository,
  paymentAccountsRepository,
  paymentAttemptsRepository,
  webhookEventsRepository,
  withServiceScope,
  type PaymentAccountRow,
} from '@veilcommerce/db';
import {
  decideSettlement,
  formatStoredAssetAmount,
  parseStoredAssetAmount,
} from '@veilcommerce/commerce';
import { AppError, paymentProviderIdSchema } from '@veilcommerce/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requirePaymentAdapter, resolvePaymentAdapter } from '../../payments.js';
import { useRawBody } from '../../plugins/raw-body.js';

/**
 * Per-route rate limit for webhook handlers. Providers retry aggressively, so the ceiling is
 * higher than the global default but keyed by source address; M3 handlers attach it via
 * `config: { rateLimit: WEBHOOK_RATE_LIMIT }`.
 */
export const WEBHOOK_RATE_LIMIT = { max: 600, timeWindow: '1 minute' } as const;

const webhookParamsSchema = z.object({
  provider: paymentProviderIdSchema,
  accountRef: z.string().trim().min(1).max(256),
});
const webhookAckSchema = z.object({ received: z.literal(true) });

/** Unknown provider account ref: the caller is a machine, not a browser - no leak-nothing rule. */
function webhookAccountNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'no payment account matches this provider and account reference',
  );
}

/** `IncomingHttpHeaders` may repeat a header as an array; adapters only ever need one value. */
function normalizeHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string') result[key] = value;
    else if (Array.isArray(value) && value.length > 0 && value[0] !== undefined)
      result[key] = value[0];
  }
  return result;
}

export const webhookRoutes: FastifyPluginAsyncZod = async (app) => {
  // Replace JSON/text parsers with a Buffer parser for everything under this prefix.
  useRawBody(app);

  app.post(
    '/:provider/:accountRef',
    {
      config: { rateLimit: WEBHOOK_RATE_LIMIT },
      schema: { params: webhookParamsSchema, response: { 200: webhookAckSchema } },
    },
    async (request, reply) => {
      const { provider, accountRef } = request.params;
      const rawBody = request.rawBody ?? Buffer.alloc(0);
      const headers = normalizeHeaders(request.headers);

      let account: PaymentAccountRow | null = null;
      if (provider !== 'fake') {
        account = await withServiceScope(app.db, (scope) =>
          paymentAccountsRepository.getByProviderAndExternalRef(scope, provider, accountRef),
        );
        if (!account) throw webhookAccountNotFound();
      }

      const resolved = resolvePaymentAdapter(provider, { env: app.env, db: app.db, account });
      const adapter = requirePaymentAdapter(resolved);

      // Throws `WEBHOOK_SIGNATURE_INVALID` (401) or `PAYMENT_WEBHOOKS_UNSUPPORTED` (405) on
      // failure; nothing below this line ever runs for an unverified request.
      const verified = await adapter.verifyWebhook(rawBody, headers, accountRef);

      const outcome = await withServiceScope(app.db, async (scope) => {
        const attempt = await paymentAttemptsRepository.getByProviderInvoiceId(
          scope,
          provider,
          verified.providerInvoiceId,
        );
        const inserted = await webhookEventsRepository.insertIfAbsent(scope, {
          provider,
          accountRef,
          eventId: verified.eventId,
          storeId: attempt?.storeId ?? null,
          eventType: verified.type,
          payloadDigest: verified.payloadDigest,
        });
        if (inserted.duplicate) return 'duplicate' as const;
        if (!attempt) {
          await webhookEventsRepository.markProcessed(
            scope,
            inserted.row.id,
            'no matching payment attempt',
          );
          return 'unmatched' as const;
        }

        const expected = parseStoredAssetAmount(
          attempt.asset,
          attempt.network,
          attempt.expectedAmount,
        );
        const decision = decideSettlement(
          {
            status: attempt.status,
            expectedAmountBaseUnits: expected.amountBaseUnits,
            asset: attempt.asset,
            network: attempt.network,
          },
          {
            state: verified.state,
            received: verified.received
              ? {
                  amountBaseUnits: verified.received.amountBaseUnits,
                  asset: verified.received.asset,
                  network: verified.received.network,
                }
              : undefined,
          },
        );

        if (decision.paymentStatus !== attempt.status) {
          await paymentAttemptsRepository.transition(
            scope,
            attempt.storeId,
            attempt.id,
            decision.paymentStatus,
            {
              settledAmount:
                decision.paymentStatus === 'settled' && verified.received
                  ? formatStoredAssetAmount(verified.received)
                  : undefined,
            },
          );
        }
        if (decision.orderStatus) {
          await ordersRepository.transition(
            scope,
            attempt.orderId,
            decision.orderStatus,
            {},
            attempt.storeId,
          );
          // Entitlements + delivery/receipt outbox rows, written once (M4 design, docs/
          // M4_DESIGN.md §2) - idempotent by unique index, so a webhook racing the reconciliation
          // sweep or a retried delivery never double-mints anything.
          if (decision.orderStatus === 'paid') {
            await fulfillmentRepository.fulfillOrder(scope, attempt.storeId, attempt.orderId);
          }
        }
        await webhookEventsRepository.markProcessed(scope, inserted.row.id, null);
        return decision.reason;
      });

      request.log.info(
        { provider, accountRef, eventId: verified.eventId, outcome },
        'webhook processed',
      );
      return reply.status(200).send({ received: true });
    },
  );
};
