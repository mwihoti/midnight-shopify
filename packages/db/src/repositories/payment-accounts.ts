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
        settlementConfig: input.settlementConfig ?? null,
      })
      .returning({ id: paymentAccounts.id });
    insertedId = rows[0]?.id;
  } catch (error) {
    translatePgError(error, WRITE_ERRORS);
  }
  if (!insertedId) throw new Error('payment_accounts insert returned no row');
  const created = await getById(scope, insertedId);
  if (!created) throw new Error('created payment account is not visible to its creator');
  await auditEventsRepository.record(scope, {
    action: 'payment_account.create',
    resourceId: created.id,
    actorId: actor.userId ?? null,
    ipHash: actor.ipHash ?? null,
    metadata: { provider: created.provider },
  });
  return created;
}

async function getById(scope: StoreScope, accountId: string): Promise<PaymentAccountRow | null> {
  const rows = await scope.tx
    .select()
    .from(paymentAccounts)
    .where(and(tenant(scope), eq(paymentAccounts.id, accountId)))
    .limit(1);
  return rows[0] ?? null;
}

async function list(scope: StoreScope): Promise<PaymentAccountRow[]> {
  return scope.tx
    .select()
    .from(paymentAccounts)
    .where(tenant(scope))
    .orderBy(paymentAccounts.createdAt);
}

/** Checkout's lookup: the store's ACTIVE account for one provider, before any tenant scope exists. */
async function getActiveForProviderService(
  scope: ServiceScope,
  storeId: string,
  provider: string,
): Promise<PaymentAccountRow | null> {
  const rows = await scope.tx
    .select()
    .from(paymentAccounts)
    .where(
      and(
        eq(paymentAccounts.storeId, storeId),
        eq(paymentAccounts.provider, provider as (typeof paymentAccounts.$inferInsert)['provider']),
        eq(paymentAccounts.status, 'active'),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Webhook ingress's lookup: the account is identified by the provider and ITS OWN account ref
 * (the `:accountRef` path segment, plan section 6 step 3), before the store is known at all - this
 * is the one read in the package that is not scoped by `storeId`, because resolving `storeId` is
 * exactly what this call is for.
 */
async function getByProviderAndExternalRef(
  scope: ServiceScope,
  provider: string,
  externalAccountRef: string,
): Promise<PaymentAccountRow | null> {
  const rows = await scope.tx
    .select()
    .from(paymentAccounts)
    .where(
      and(
        eq(paymentAccounts.provider, provider as (typeof paymentAccounts.$inferInsert)['provider']),
        eq(paymentAccounts.externalAccountRef, externalAccountRef),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Field / status patch. Activating a second account for a provider that already has one ACTIVE is
 * `CONFLICT { field: 'status' }` from the partial unique index, not a pre-check - see the file
 * header. A `CONFLICT` on `externalAccountRef` instead means another store already registered that
 * same provider account, which the merchant cannot resolve by disabling anything of their own.
 */
async function update(
  scope: StoreScope,
  accountId: string,
  patch: PaymentAccountPatch,
  actor: AuditActor = {},
): Promise<PaymentAccountRow | null> {
  const current = await getById(scope, accountId);
  if (!current) return null;

  const set: Partial<typeof paymentAccounts.$inferInsert> = {};
  if (patch.secretRef !== undefined) set.secretRef = patch.secretRef;
  if (patch.settlementConfig !== undefined) set.settlementConfig = patch.settlementConfig;
  if (patch.status !== undefined) set.status = patch.status;
  if (Object.keys(set).length === 0) return current;
  const fields = Object.keys(set);
  set.updatedAt = new Date();

  try {
    await scope.tx
      .update(paymentAccounts)
      .set(set)
      .where(and(tenant(scope), eq(paymentAccounts.id, accountId)));
  } catch (error) {
    translatePgError(error, WRITE_ERRORS);
  }
  await auditEventsRepository.record(scope, {
    action: 'payment_account.update',
    resourceId: accountId,
    actorId: actor.userId ?? null,
    ipHash: actor.ipHash ?? null,
    metadata: { fields, provider: current.provider },
  });
  const updated = await getById(scope, accountId);
  if (!updated) {
    throw new AppError('FORBIDDEN', 'the caller may not edit this payment account', {
      details: { reason: 'rls' },
    });
  }
  return updated;
}

export const paymentAccountsRepository = {
  create,
  getById,
  list,
  getActiveForProviderService,
  getByProviderAndExternalRef,
  update,
} as const;
