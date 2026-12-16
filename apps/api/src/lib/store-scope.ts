/**
 * Shared store-scope helpers for the M3 merchant routes (payment-accounts, orders). The same
 * `resolveStore(db, userId, storeId)` / manager-role-check pair already exists, independently
 * written, inside `routes/v1/products.ts` and `routes/v1/assets.ts` (and `storeNotFound` in
 * `routes/v1/stores.ts`); those files are left as they are (one of them documents a hand-verified
 * ESM import-cycle hazard around exactly this helper, `routes/v1/stores.ts` lines ~104-120 - not
 * worth touching for a cosmetic dedupe). This module is the single copy for every merchant route
 * added from M3 onward, so the duplication does not grow a third and fourth time.
 *
 * `resolveStore` is the one enforcement point for "the store id in the path is a selector, never
 * authority" (M2 design §7): it re-resolves the path's store id under the CALLER'S OWN
 * `withUserScope`, so a store the caller cannot see throws the byte-identical 404 of a missing one,
 * never a 403 that would confirm the store exists.
 */
import {
  type DbHandle,
  isManagerRole,
  storesRepository,
  type StoreWithRole,
  withUserScope,
} from '@veilcommerce/db';
import { AppError } from '@veilcommerce/shared';

/** Same body for a missing store, another tenant's store and a store RLS hides. */
export function storeNotFound(): AppError {
  return new AppError('NOT_FOUND', 'store not found');
}

/** Re-resolve the path's store under the caller's own scope. An invisible store is `storeNotFound()`. */
export async function resolveStore(
  db: DbHandle,
  userId: string,
  storeId: string,
): Promise<StoreWithRole> {
  const store = await withUserScope(db, userId, (scope) =>
    storesRepository.getForUser(scope, storeId),
  );
  if (!store) throw storeNotFound();
  return store;
}

/** Visible but under-privileged: `403`, never `404` (the caller already knows the store exists). */
export function assertManager(store: StoreWithRole, action: string): void {
  if (!isManagerRole(store.role)) {
    throw new AppError('FORBIDDEN', `only an organisation owner or admin can ${action}`, {
      details: { reason: 'manager_role_required', role: store.role },
    });
  }
}
