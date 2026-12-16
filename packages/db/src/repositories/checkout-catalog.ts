/**
 * Checkout-only catalogue read (M3 design, docs/M3_DESIGN.md). Unlike `publicCatalogRepository`
 * (which deliberately omits every id - M2_DESIGN section 5.2), checkout needs `products.id` for the
 * `order_items` foreign key and the current verified asset version to snapshot into
 * `order_items.asset_version`. Those two facts never belong in any public response body, so this
 * file takes a `ServiceScope`, not a `PublicStoreScope`: checkout runs server-side, before the
 * order exists, from an anonymous buyer who holds no membership `withStoreScope` could use and
 * whom `withPublicStoreScope`'s RESTRICTIVE policies would block from writing `orders`/
 * `order_items` anyway (docs/M2_DESIGN.md section 5.2's RESTRICTIVE list).
 *
 * Because a `ServiceScope` bypasses RLS entirely, `storeId` AND `status = 'published'` are both
 * hard-coded into the query below, exactly as `publicCatalogRepository` hard-codes them under RLS -
 * the difference is that here it is the only thing standing between this read and every tenant's
 * draft products.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { ServiceScope } from '../client.js';
import { productAssets, products } from '../schema/index.js';

/** A published product resolved for checkout: carries the ids order_items needs, nothing else. */
export interface CheckoutProductRow {
  id: string;
  slug: string;
  title: string;
  priceMinor: bigint;
  currency: string;
  /** `max(version)` of this product's `verified` assets. A published product always has >= 1: see `productsRepository.transition`'s publish precondition, and a `verified` asset is immutable (never deleted) - see `packages/db/src/schema/product-assets.ts` / M2_DESIGN section 3. */
  assetVersion: number;
}

/**
 * Published products matching `slugs`, scoped to `storeId` explicitly (no RLS to lean on). A slug
 * the buyer asked for that is missing from the result (draft, archived, unknown, or belonging to
 * another store) must be treated by the caller as a line to refuse - never priced from the
 * request's own numbers, same rule `publicCatalogRepository.listPublishedForCart` documents.
 */
async function resolveLines(
  scope: ServiceScope,
  storeId: string,
  slugs: readonly string[],
): Promise<CheckoutProductRow[]> {
  const unique = [...new Set(slugs)];
  if (unique.length === 0) return [];
  const productRows = await scope.tx
    .select({
      id: products.id,
      slug: products.slug,
      title: products.title,
      priceMinor: products.priceMinor,
      currency: products.currency,
    })
