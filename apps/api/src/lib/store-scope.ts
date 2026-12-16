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
