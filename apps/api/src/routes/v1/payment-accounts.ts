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
