/**
 * Public catalogue repository (M2, docs/M2_DESIGN.md sections 5.2, 5.3 and 7.2).
 *
 * The ONLY repository that accepts a `PublicStoreScope`, and it accepts nothing else: the type
 * carries `readonly publicCatalog: true`, which `StoreScope` declares as `?: never`, so a merchant
 * transaction cannot be passed here and a storefront transaction cannot be passed to
 * `productsRepository`. Two defences stack:
 *
 *   1. RLS. `withPublicStoreScope` sets `app.scope_kind = 'public_catalog'`, and the RESTRICTIVE
 *      `*_not_public_catalog` policies (drizzle/0006) remove product_assets - object keys, content
 *      hashes - along with orders, order_items, payment_accounts, payment_attempts, entitlements and
 *      download_tokens from the transaction entirely. No query written here can reach them.
 *   2. This repository. `products` stays readable (the storefront has to read it), so every query
 *      below hard-codes `status = 'published'`. Draft and archived products are not "filtered out
 *      by a WHERE the caller passed"; the predicate is not a parameter.
 *
 * No projection here includes `store_id`, and the catalogue grid includes no `id` either: a product
 * id is not part of the public contract and must not appear in a response body - not as a field, and
 * not inside the opaque `nextCursor`, which is why the public keyset is `(created_at, slug)` while
 * the merchant one is `(created_at, id)`. The single product
 * read is the one exception, exactly as `PublicStoreRow.id` is for stores (section 7.2): it carries
 * `id` as the server-side bridge to `listPublishedAssetMetadata`, and the DTO mapper MUST strip it.
 * Prices are `bigint` minor units; the API converts them with `.toString()` for JSON.
 *
 * `listPublishedAssetMetadata` is the one query here that reaches data the restrictive policy hides,
 * and it does so through the SECURITY DEFINER projection `veilcommerce_published_asset_metadata`
 * (drizzle/0006, M2_DESIGN section 5.2.1) rather than by opening a tenant scope in a public request
 * handler. See the note on that function.
 */
import { type SQL, and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { PublicStoreScope } from '../client.js';
import { products } from '../schema/index.js';
import {
  CURSOR_AT_PATTERN,
  CURSOR_SEPARATOR,
  invalidCursor,
  type ProductListPage,
} from './products.js';

/** A published product as a buyer may see it. No ids of any kind. */
export interface PublicProductRow {
  slug: string;
  title: string;
  description: string;
  priceMinor: bigint;
  currency: string;
  publishedAt: Date | null;
  /** Kept out of the DTO; the keyset cursor is built from it. */
  createdAt: Date;
}

/**
 * One published product, with the server-side bridge id the asset projection needs.
 *
 * `id` exists for exactly one reason: `listPublishedAssetMetadata` and the SECURITY DEFINER function
 * behind it are keyed on `(store_id, product_id)`, and a slug cannot be handed to them without
 * trusting a second lookup. It is the same bridge `PublicStoreRow.id` already is (M2_DESIGN section
 * 7.2: "it MUST be stripped from every response body"). The grid - `listPublishedProducts` - does
 * NOT carry it, because nothing in that path needs it.
 */
export interface PublicProductDetailRow extends PublicProductRow {
  /** Server-side only. Never serialise this: `PublicProductDto` carries no id of any kind. */
  id: string;
}

export interface PublicCatalogPage extends Omit<ProductListPage, 'items'> {
  items: PublicProductRow[];
}

/**
 * Buyer-visible asset metadata: no id, no store id, no product id, no object key, no hash.
 *
 * `sizeBytes` is not nullable here even though the column is: the projection returns `verified`
 * rows only, and `product_assets_verified_requires_hash_and_size_check` makes a verified row with a
 * NULL size impossible. It is a `bigint`, so the API must send it as a string (`.toString()`).
 */
export interface PublicProductAssetRow {
  fileName: string;
  sizeBytes: bigint;
  contentType: string;
}

export interface PublicCatalogListOptions {
  limit?: number | undefined;
  cursor?: string | null | undefined;
}

/** Maximum page size (docs/M2_DESIGN.md section 7.1); same bound as the merchant list. */
export const PUBLIC_CATALOG_LIMIT_MAX = 100;
export const PUBLIC_CATALOG_LIMIT_DEFAULT = 24;

const publicProjection = {
  slug: products.slug,
  title: products.title,
  description: products.description,
  priceMinor: products.priceMinor,
  currency: products.currency,
  publishedAt: products.publishedAt,
  createdAt: products.createdAt,
};

/** Microsecond-precision keyset position; see `CURSOR_AT` in `repositories/products.ts`. */
const PUBLIC_CURSOR_AT = sql<string>`to_char(${products.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * A keyset position on `(created_at, slug)`, NOT `(created_at, id)` like the merchant list.
 *
 * The merchant cursor embeds a product id, and `nextCursor` is part of a response body: handing a
 * buyer a base64url blob with an id inside it would break the "no ids of any kind" rule this file
 * states about itself, however opaque the blob looks. `(store_id, slug)` is unique
 * (`products_store_id_slug_unique`), so the slug is just as stable a tiebreaker, and every slug on
 * the page is already public. The cursor is still opaque and still not an API contract.
 */
interface PublicCursorPosition {
  cursorAt: string;
  slug: string;
}

/** Slugs come from `productSlugSchema`; this is the decode-side bound, deliberately permissive. */
const PUBLIC_CURSOR_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,126}[a-z0-9]$|^[a-z0-9]$/;

function encodePublicCursor(position: PublicCursorPosition): string {
  return Buffer.from(`${position.cursorAt}${CURSOR_SEPARATOR}${position.slug}`, 'utf8').toString(
    'base64url',
  );
}

/** `(created_at, slug) > cursor`, or `VALIDATION_FAILED` `{ field: 'cursor' }`. */
function publicCursorCondition(cursor: string): SQL {
  let decoded: string;
  try {
    decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    return invalidCursor();
  }
  const separator = decoded.indexOf(CURSOR_SEPARATOR);
  if (separator <= 0) return invalidCursor();
  const cursorAt = decoded.slice(0, separator);
  const slug = decoded.slice(separator + 1);
  // Both halves are bind parameters, but they are also cast in SQL, so a malformed cursor would be
  // a 500 rather than a 400 without this check.
  if (!CURSOR_AT_PATTERN.test(cursorAt) || !PUBLIC_CURSOR_SLUG_PATTERN.test(slug)) {
    return invalidCursor();
  }
  return sql`(${products.createdAt}, ${products.slug}) > (${cursorAt}::timestamptz, ${slug}::text)`;
}

/** `store_id` from the scope AND `status = 'published'`, on every single query. */
function publishedInStore(scope: PublicStoreScope): SQL {
  const predicate = and(eq(products.storeId, scope.storeId), eq(products.status, 'published'));
  if (!predicate) throw new Error('publicCatalogRepository: empty predicate');
  return predicate;
}

/** The storefront grid, keyset-paginated on `(created_at, slug)`; see {@link PublicCursorPosition}. */
async function listPublishedProducts(
  scope: PublicStoreScope,
  options: PublicCatalogListOptions = {},
): Promise<PublicCatalogPage> {
  const limit = Math.min(
    Math.max(options.limit ?? PUBLIC_CATALOG_LIMIT_DEFAULT, 1),
    PUBLIC_CATALOG_LIMIT_MAX,
  );
  const conditions = [publishedInStore(scope)];
  if (options.cursor !== undefined && options.cursor !== null && options.cursor !== '') {
    conditions.push(publicCursorCondition(options.cursor));
  }
  // `cursorAt` is selected only to build the next cursor and is dropped before returning. No `id`
  // is selected at all here: a product id is not part of the public contract, and the cursor is
  // keyed on the slug precisely so that staying inside that rule costs nothing.
  const rows = await scope.tx
    .select({ ...publicProjection, cursorAt: PUBLIC_CURSOR_AT })
    .from(products)
    .where(and(...conditions))
    .orderBy(asc(products.createdAt), asc(products.slug))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(({ cursorAt: _cursorAt, ...row }) => row),
    nextCursor: rows.length > limit && last ? encodePublicCursor(last) : null,
  };
}

/**
 * One published product by slug, or null for draft, archived and unknown alike (same 404).
 *
 * Carries `id` on top of the grid projection; see `PublicProductDetailRow`.
 */
async function getPublishedProductBySlug(
  scope: PublicStoreScope,
  slug: string,
): Promise<PublicProductDetailRow | null> {
  const rows = await scope.tx
    .select({ ...publicProjection, id: products.id })
    .from(products)
    .where(and(publishedInStore(scope), eq(products.slug, slug)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The published products behind a cart cookie, for server-side pricing. A slug the buyer asks for
 * that is missing from the result is a line the cart must refuse - never a line priced from the
 * cookie's own numbers. Duplicate and unknown slugs simply do not appear twice / at all.
 */
async function listPublishedForCart(
  scope: PublicStoreScope,
  slugs: readonly string[],
): Promise<PublicProductRow[]> {
  const unique = [...new Set(slugs)];
  if (unique.length === 0) return [];
  return scope.tx
    .select(publicProjection)
    .from(products)
    .where(and(publishedInStore(scope), inArray(products.slug, unique)))
    .orderBy(asc(products.createdAt), asc(products.id));
}

/**
 * The buyer-visible metadata of one published product's verified assets, oldest version first.
 *
 * This is the only read in the package that reaches `product_assets` from a storefront transaction,
 * and it does not read the table: the RESTRICTIVE `product_assets_not_public_catalog` policy still
 * applies to every query this scope can write. It calls the SECURITY DEFINER projection
 * `veilcommerce_published_asset_metadata(p_store_id, p_product_id)` (drizzle/0006), which
 *
 *   * returns exactly `(file_name, size_bytes, content_type)` - `object_key` and `content_hash`
 *     are not in its RETURNS TABLE and so cannot be asked for;
 *   * re-checks `state = 'verified'` and `status = 'published'` in SQL, so a draft product or a
 *     pending / quarantined upload yields nothing whatever the caller passes;
 *   * requires `store_id = veilcommerce_current_store_id()` on top of `p_store_id`, so the scope -
 *     not the argument - decides the tenant, and an unscoped transaction gets zero rows.
 *
 * `productId` comes from `getPublishedProductBySlug`'s `id` - a server-side bridge, never a path
 * segment or a body field, and never echoed in a response.
 *
 * `size_bytes` is cast to text in SQL because this goes through `tx.execute`, not a drizzle select:
 * the driver has no column metadata to apply `mode: 'bigint'` to, and an int8 would arrive as a
 * JavaScript string anyway. Converting here keeps `bigint` the single in-process representation.
 */
async function listPublishedAssetMetadata(
  scope: PublicStoreScope,
  productId: string,
): Promise<PublicProductAssetRow[]> {
  const rows = await scope.tx.execute<{
    file_name: string;
    size_bytes: string | null;
    content_type: string;
  }>(
    sql`SELECT file_name, size_bytes::text AS size_bytes, content_type
        FROM veilcommerce_published_asset_metadata(${scope.storeId}::uuid, ${productId}::uuid)`,
  );
  return rows.map((row) => {
    if (row.size_bytes === null) {
      // Unreachable: the function returns verified rows only and
      // product_assets_verified_requires_hash_and_size_check makes a verified NULL size impossible.
      throw new Error(
        'veilcommerce_published_asset_metadata returned a verified asset with no size_bytes',
      );
    }
    return {
      fileName: row.file_name,
      sizeBytes: BigInt(row.size_bytes),
      contentType: row.content_type,
    };
  });
}

export const publicCatalogRepository = {
  listPublishedProducts,
  getPublishedProductBySlug,
  listPublishedForCart,
  listPublishedAssetMetadata,
} as const;
