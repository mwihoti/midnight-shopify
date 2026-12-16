/**
 * Entitlements repository (M4 design, docs/M4_DESIGN.md §2). An entitlement is minted once per
 * purchased unit, exactly when an order becomes `paid` (`fulfillmentRepository.fulfillOrder`,
 * `./fulfillment.js`, the only caller `createForOrder` expects). Everything here is service-role:
 * fulfilment runs from webhook ingress, the reconciliation worker and the merchant
 * exception-resolution route, none of which hold a `StoreScope`.
 */
import { and, eq, inArray } from 'drizzle-orm';

import type { ServiceScope } from '../client.js';
import { entitlements, orderItems, productAssets } from '../schema/index.js';

export type EntitlementRow = typeof entitlements.$inferSelect;
export type SoldAssetRow = typeof productAssets.$inferSelect;

export interface NewEntitlementLineInput {
  orderItemId: string;
  quantity: number;
}

/**
 * Insert one entitlement per unit of `quantity` for each line, `onConflictDoNothing` on
 * `entitlements_order_item_id_sequence_no_unique` - the actual idempotency guarantee (docs/
 * M4_DESIGN.md §2): calling this twice for the same order mints nothing extra, so the caller never
 * has to prove it will only ever be called once.
 */
async function createForOrder(
  scope: ServiceScope,
  storeId: string,
  ownerBinding: string,
  lines: readonly NewEntitlementLineInput[],
): Promise<EntitlementRow[]> {
  const values = lines.flatMap((line) =>
    Array.from({ length: line.quantity }, (_unused, index) => ({
      storeId,
