/**
 * Payment-account repository (M3 design, docs/M3_DESIGN.md). A `payment_accounts` row names the
 * merchant's OWN account at a provider (plan section 4: "merchant-owned account identifier");
 * settlement always goes there, never to a platform wallet. The provider API key, when a provider
 * needs one, is sealed by the caller with `@veilcommerce/shared`'s `sealSecret` before it reaches
 * this file - `secretRef` here is already ciphertext, and this repository never decrypts it.
 *
 * Two call shapes:
 *   - The merchant dashboard (create / list / get / update) holds a `StoreScope`; `storeId` and
 *     RLS both come from it.
 *   - Checkout needs the store's ACTIVE account for the buyer's chosen provider before any tenant
 *     membership exists, so `getActiveForProviderService` takes a `ServiceScope` with `storeId`
 *     explicit, exactly like `checkoutCatalogRepository`.
 *
 * At most one ACTIVE account per `(storeId, provider)` is enforced by the partial unique index
 * `payment_accounts_store_id_provider_active_unique` (`drizzle/0008`), not by a check-then-insert
 * here: a race between two requests activating different accounts for the same provider would
 * otherwise let both through.
 */
import { AppError } from '@veilcommerce/shared';
import { and, eq } from 'drizzle-orm';

import type { ServiceScope, StoreScope } from '../client.js';
import { type PAYMENT_ACCOUNT_STATUSES, paymentAccounts } from '../schema/index.js';
import { type AuditActor, auditEventsRepository } from './audit-events.js';
import { translatePgError } from './pg-errors.js';

export type PaymentAccountRow = typeof paymentAccounts.$inferSelect;
export type PaymentAccountStatus = (typeof PAYMENT_ACCOUNT_STATUSES)[number];

export interface NewPaymentAccountInput {
  provider: string;
  externalAccountRef: string;
  /** Already-sealed ciphertext (`sealSecret`), or null when the provider needs no secret (Hushh). */
  secretRef?: string | null | undefined;
  settlementConfig?: Record<string, unknown> | null | undefined;
}

export interface PaymentAccountPatch {
  secretRef?: string | null | undefined;
  settlementConfig?: Record<string, unknown> | null | undefined;
  status?: PaymentAccountStatus | undefined;
}

const PAYMENT_ACCOUNT_CONFLICTS = {
  payment_accounts_provider_external_ref_unique: 'externalAccountRef',
  payment_accounts_store_id_provider_active_unique: 'status',
} as const;
const WRITE_ERRORS = { unique: PAYMENT_ACCOUNT_CONFLICTS, rlsAsForbidden: true } as const;

function tenant(scope: StoreScope) {
  return eq(paymentAccounts.storeId, scope.storeId);
}

async function create(
  scope: StoreScope,
  input: NewPaymentAccountInput,
  actor: AuditActor = {},
): Promise<PaymentAccountRow> {
  let insertedId: string | undefined;
  try {
    const rows = await scope.tx
      .insert(paymentAccounts)
      .values({
        storeId: scope.storeId,
        provider: input.provider as (typeof paymentAccounts.$inferInsert)['provider'],
        externalAccountRef: input.externalAccountRef,
        status: 'pending',
        secretRef: input.secretRef ?? null,
