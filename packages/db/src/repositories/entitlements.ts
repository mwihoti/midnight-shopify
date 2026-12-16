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
      orderItemId: line.orderItemId,
      sequenceNo: index + 1,
      ownerBinding,
    })),
  );
  if (values.length === 0) return [];
  await scope.tx.insert(entitlements).values(values).onConflictDoNothing();
  const orderItemIds = [...new Set(lines.map((line) => line.orderItemId))];
  return scope.tx
    .select()
    .from(entitlements)
    .where(and(eq(entitlements.storeId, storeId), inArray(entitlements.orderItemId, orderItemIds)));
}

async function listByIds(
  scope: ServiceScope,
  storeId: string,
  ids: readonly string[],
): Promise<EntitlementRow[]> {
  if (ids.length === 0) return [];
  return scope.tx
    .select()
    .from(entitlements)
    .where(and(eq(entitlements.storeId, storeId), inArray(entitlements.id, [...ids])));
}

async function listByOrderItemIds(
  scope: ServiceScope,
  storeId: string,
  orderItemIds: readonly string[],
): Promise<EntitlementRow[]> {
  if (orderItemIds.length === 0) return [];
  return scope.tx
    .select()
    .from(entitlements)
    .where(
      and(eq(entitlements.storeId, storeId), inArray(entitlements.orderItemId, [...orderItemIds])),
    );
}

/**
 * Revoke every active entitlement for the given order items (a refund confirmation, docs/
 * M4_DESIGN.md §6). A `download_tokens` row needs no separate action: the download route
 * re-checks the owning entitlement's state on every redemption.
 */
async function revokeForOrderItems(
  scope: ServiceScope,
  storeId: string,
  orderItemIds: readonly string[],
  reason: string,
): Promise<void> {
  if (orderItemIds.length === 0) return;
  await scope.tx
    .update(entitlements)
    .set({ state: 'revoked', revokedAt: new Date(), revokedReason: reason })
    .where(
      and(
        eq(entitlements.storeId, storeId),
        inArray(entitlements.orderItemId, [...orderItemIds]),
        eq(entitlements.state, 'active'),
      ),
    );
}

/**
 * The exact asset version an entitlement's order item was SOLD with - never "latest" (docs/
 * M4_DESIGN.md §5 step 4): a merchant replacing a file after sale must not change what an
 * already-sold buyer receives. Two separate, properly-scoped queries joined in JS, not a raw `sql`
 * correlated subquery across `order_items`/`product_assets` - the exact bug class `docs/
 * M3_DESIGN.md §10` deviation 2 found reconciling similarly shaped tables.
 */
async function resolveSoldAsset(
  scope: ServiceScope,
  storeId: string,
  orderItemId: string,
): Promise<SoldAssetRow | null> {
  const items = await scope.tx
    .select({ productId: orderItems.productId, assetVersion: orderItems.assetVersion })
    .from(orderItems)
    .where(and(eq(orderItems.storeId, storeId), eq(orderItems.id, orderItemId)))
    .limit(1);
  const item = items[0];
  if (!item) return null;
  const assets = await scope.tx
    .select()
    .from(productAssets)
    .where(
      and(
        eq(productAssets.storeId, storeId),
        eq(productAssets.productId, item.productId),
        eq(productAssets.version, item.assetVersion),
      ),
    )
    .limit(1);
  return assets[0] ?? null;
}

export const entitlementsRepository = {
  createForOrder,
  listByIds,
  listByOrderItemIds,
  revokeForOrderItems,
  resolveSoldAsset,
} as const;
