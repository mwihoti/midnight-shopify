/**
 * Merchant payment-account routes (M3 design, docs/M3_DESIGN.md).
 *
 *   GET   /v1/stores/:id/payment-accounts              200 { items: PaymentAccountDto[] }
 *   POST  /v1/stores/:id/payment-accounts              201 PaymentAccountDto
 *   PATCH /v1/stores/:id/payment-accounts/:accountId   200 PaymentAccountDto
 *
 * `apiKey` is sealed with `@veilcommerce/shared`'s `sealSecret` the moment it arrives here and is
 * never read back by any response: `PaymentAccountDto.hasApiKey` is the only signal a client gets.
 * Same rules as `routes/v1/products.ts`: the store id is re-resolved under the caller's own scope
 * (`resolveStore`), and only a manager may write.
 */
import {
  type PaymentAccountRow,
  paymentAccountsRepository,
  withStoreScope,
} from '@veilcommerce/db';
import {
  AppError,
  createPaymentAccountBodySchema,
  sealSecret,
  updatePaymentAccountBodySchema,
  uuidSchema,
} from '@veilcommerce/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import {
  paymentAccountDtoSchema,
  paymentAccountListSchema,
  toPaymentAccountDto,
} from '../../lib/dto.js';
import { requireSecretEncryptionKey } from '../../lib/secrets.js';
import { assertManager, resolveStore } from '../../lib/store-scope.js';
import { requireUser } from '../../plugins/session.js';

export const PAYMENT_ACCOUNT_WRITE_RATE_LIMIT = { max: 30, timeWindow: '1 minute' } as const;

const storeIdParamsSchema = z.object({ id: uuidSchema });
const accountParamsSchema = storeIdParamsSchema.extend({ accountId: uuidSchema });

/** Same body for a missing account, another tenant's account and an account RLS hides. */
export function paymentAccountNotFound(): AppError {
  return new AppError('NOT_FOUND', 'payment account not found');
}

export const paymentAccountRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/stores/:id/payment-accounts',
    { schema: { params: storeIdParamsSchema, response: { 200: paymentAccountListSchema } } },
    async (request) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      const items = await withStoreScope(app.db, store.id, (scope) =>
        paymentAccountsRepository.list(scope),
      );
      return { items: items.map(toPaymentAccountDto) };
    },
  );

  app.post(
    '/stores/:id/payment-accounts',
    {
      config: { rateLimit: PAYMENT_ACCOUNT_WRITE_RATE_LIMIT },
      schema: {
        params: storeIdParamsSchema,
        body: createPaymentAccountBodySchema,
        response: { 201: paymentAccountDtoSchema },
      },
    },
    async (request, reply) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      assertManager(store, 'manage payment accounts');
      const body = request.body;
      const secretRef =
        body.apiKey === undefined
          ? null
          : sealSecret(body.apiKey, requireSecretEncryptionKey(app.env));
      const account: PaymentAccountRow = await withStoreScope(app.db, store.id, (scope) =>
        paymentAccountsRepository.create(
          scope,
          {
            provider: body.provider,
            externalAccountRef: body.externalAccountRef,
            secretRef,
            settlementConfig: body.settlementConfig ?? null,
          },
          { userId },
        ),
      );
      request.log.info(
        { userId, storeId: store.id, accountId: account.id, provider: account.provider },
        'payment account created',
      );
      return reply.status(201).send(toPaymentAccountDto(account));
    },
  );

  app.patch(
    '/stores/:id/payment-accounts/:accountId',
    {
      config: { rateLimit: PAYMENT_ACCOUNT_WRITE_RATE_LIMIT },
      schema: {
        params: accountParamsSchema,
        body: updatePaymentAccountBodySchema,
        response: { 200: paymentAccountDtoSchema },
      },
    },
    async (request) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      assertManager(store, 'manage payment accounts');
      const body = request.body;
      const secretRef =
        body.apiKey === undefined
          ? undefined
          : sealSecret(body.apiKey, requireSecretEncryptionKey(app.env));
      const account = await withStoreScope(app.db, store.id, (scope) =>
        paymentAccountsRepository.update(
          scope,
          request.params.accountId,
          { secretRef, settlementConfig: body.settlementConfig, status: body.status },
          { userId },
        ),
      );
      if (!account) throw paymentAccountNotFound();
      request.log.info(
        { userId, storeId: store.id, accountId: account.id },
        'payment account updated',
      );
      return toPaymentAccountDto(account);
    },
  );
};
