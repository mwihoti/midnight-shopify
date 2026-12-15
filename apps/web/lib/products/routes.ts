/**
 * Merchant catalogue route helpers (M2 design §8.1), mirroring `lib/stores/routes.ts`.
 *
 * Every outcome of a product mutation travels in a one-shot query flag on a redirect
 * (`?created=1`, `?saved=1`, `?error=<code>`) because there is no `revalidatePath` anywhere in
 * `apps/web`: freshness comes from every page being dynamic. Adding caching here would break that
 * model silently.
 *
 * Parameter rule: an id that is not a UUID is `notFound()` in the page before any API call. The API
 * would answer 404 anyway (RLS hides another tenant's row); this only keeps malformed input out of
 * the logs and saves a database round trip.
 *
 * Pure; unit tested in `routes.test.ts`.
 */
import { uuidSchema } from '@veilcommerce/shared';

/**
 * Rows fetched per page of the merchant product list. Deliberately small: the list renders an
 * asset count per product and the API has no `assetCount` field, so the page issues one
 * `GET …/assets` per row (see the follow-up in the M2 report). The API clamps `?limit` to 100.
 */
export const PRODUCT_LIST_PAGE_LIMIT = 12;

/** Longest `?cursor` the API accepts (`paginationQueryShape` in `apps/api`). */
export const PRODUCT_CURSOR_MAX_LENGTH = 256;

export type ProductErrorCode =
  'forbidden' | 'not_found' | 'conflict' | 'needs_asset' | 'storage' | 'failed';

export interface ProductFlags {
  created?: boolean | undefined;
  saved?: boolean | undefined;
  error?: ProductErrorCode | undefined;
  /** Keyset cursor for the next page of the list (`{ items, nextCursor }`). */
  cursor?: string | undefined;
}

/** Every flag resolved, as the product pages consume them. */
export interface ParsedProductFlags {
  created: boolean;
  saved: boolean;
  error: ProductErrorCode | undefined;
  cursor: string | undefined;
}

const PRODUCT_ERROR_CODES: ReadonlySet<string> = new Set<ProductErrorCode>([
  'forbidden',
  'not_found',
  'conflict',
  'needs_asset',
  'storage',
  'failed',
]);

/**
 * Human text for `?error=<code>` after a status or asset action failed (rendered in an Alert).
 * `needs_asset` is the 422 of M2 design §7.5 — publishing requires at least one `verified` file —
 * and it must never reach the user as an unhandled throw.
 */
export const PRODUCT_ERROR_MESSAGES: Readonly<Record<ProductErrorCode, string>> = {
  forbidden: 'You do not have permission to change this product. Only owners and admins can.',
  not_found: 'This product is no longer visible to you.',
  conflict: 'The product is in a state that does not allow that change. Reload and try again.',
  needs_asset:
    'This product needs at least one verified file before it can be published. Upload a file and wait for it to show as verified, then publish again.',
  storage: 'File storage is not configured for this deployment, so files cannot be changed.',
  failed: 'The change could not be saved. Try again shortly.',
};

function withFlags(base: string, flags: ProductFlags): string {
  const query = new URLSearchParams();
  if (flags.created) query.set('created', '1');
  if (flags.saved) query.set('saved', '1');
  if (flags.error !== undefined) query.set('error', flags.error);
  if (flags.cursor !== undefined && flags.cursor !== '') query.set('cursor', flags.cursor);
  const encoded = query.toString();
  return encoded === '' ? base : `${base}?${encoded}`;
}

/** `/dashboard/<storeId>/products` with optional one-shot flags. */
export function productsPath(storeId: string, flags: ProductFlags = {}): string {
  return withFlags(`/dashboard/${encodeURIComponent(storeId)}/products`, flags);
}

/** `/dashboard/<storeId>/products/new`. */
export function newProductPath(storeId: string): string {
  return `/dashboard/${encodeURIComponent(storeId)}/products/new`;
}

/**
 * `/dashboard/<storeId>/products/<productId>` — the merchant edit page. Not to be confused with
 * `productPath(storeSlug, productSlug)` in `lib/site.ts`, which is the PUBLIC product URL.
 */
export function productEditPath(
  storeId: string,
  productId: string,
  flags: ProductFlags = {},
): string {
  return withFlags(
    `/dashboard/${encodeURIComponent(storeId)}/products/${encodeURIComponent(productId)}`,
    flags,
  );
}

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Read the banners and the pagination cursor from `searchParams`; unknown codes are ignored. */
export function parseProductFlags(searchParams: SearchParams): ParsedProductFlags {
  const error = first(searchParams['error']);
  const cursor = first(searchParams['cursor'])?.trim();
  return {
    created: first(searchParams['created']) === '1',
    saved: first(searchParams['saved']) === '1',
    error:
      error !== undefined && PRODUCT_ERROR_CODES.has(error)
        ? (error as ProductErrorCode)
        : undefined,
    cursor:
      cursor === undefined || cursor === '' || cursor.length > PRODUCT_CURSOR_MAX_LENGTH
        ? undefined
        : cursor,
  };
}

/**
 * Map an API failure of a button action to the flag the redirect carries. 422 is the publish
 * precondition (`verified_asset_required`) and 409 covers both a taken slug and a forbidden
 * lifecycle move.
 */
export function productErrorForStatus(status: number): ProductErrorCode {
  switch (status) {
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 422:
      return 'needs_asset';
    case 503:
      return 'storage';
    default:
      return 'failed';
  }
}

/** The `[productId]` segment as a lowercase UUID, or `undefined` when it cannot be a product id. */
export function parseProductIdParam(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const parsed = uuidSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** The `[assetId]` hidden field of the asset panel; same rule as a product id. */
export function parseAssetIdParam(value: string | undefined): string | undefined {
  return parseProductIdParam(value);
}
