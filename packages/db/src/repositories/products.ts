/**
 * Product repository (M2, docs/M2_DESIGN.md section 5.3). Merchant-facing catalogue CRUD, modelled
 * on `storesRepository`: module-level projections, a private `selectForStore` builder, reads that
 * return `rows[0] ?? null` so a hidden row is `null` and never an error, and writes that re-read
 * through the projection before returning.
 *
 * All reads and writes are filtered by `scope.storeId` explicitly AND protected by RLS. The
 * `storeId` is never accepted as a separate parameter so callers cannot pass a client-supplied
 * value by accident - they must go through `withStoreScope()` with a server-derived tenant id.
 * The storefront does NOT use this repository: it opens `withPublicStoreScope` and goes through
 * `publicCatalogRepository`, which hard-codes `status = 'published'`.
 *
 * State rules enforced here (the API validates field shapes, this file validates state):
 *   - slug: editable until the product is FIRST published (`published_at IS NULL`), then fixed for
 *     good, exactly like `storesRepository`' `canChangeSlug`. A slug that has been public can never
 *     be freed, even after the product goes back to draft or is archived.
 *   - currency: immutable, and on create it is taken from the SCOPED STORE, never from the caller.
 *     "Exact pricing with asset versions" (plan section 8) cannot hold if a product and its store
 *     disagree about the unit.
 *   - status: `ALLOWED_PRODUCT_TRANSITIONS`; publishing additionally requires at least one
 *     `verified` asset (`countVerifiedAssets`), which is the M2 quarantine gate (ADR-0012).
 *
 * There is NO delete path, by design: `order_items_product_store_fk` is `ON DELETE restrict` and
 * `product_assets` cascades from `products`, so deleting a sold product would orphan
 * `order_items.asset_version`. Archive instead.
 */
import { AppError } from '@veilcommerce/shared';
import { type SQL, and, asc, eq, getTableColumns, sql } from 'drizzle-orm';

import type { StoreScope } from '../client.js';
import { type PRODUCT_STATUSES, productAssets, products, stores } from '../schema/index.js';
import { type AuditActor, auditEventsRepository, statusTransitionVerb } from './audit-events.js';
import { translatePgError } from './pg-errors.js';

export type ProductRow = typeof products.$inferSelect;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export interface NewProductInput {
  /** Unique per store (not globally); validated by the API against the shared slug schema. */
  slug: string;
  title: string;
  description?: string | undefined;
  /** Integer minor units. `bigint` end to end; the API parses it from a string. */
  priceMinor: bigint;
}

export interface ProductPatch {
  title?: string | undefined;
  description?: string | undefined;
  priceMinor?: bigint | undefined;
  /** Allowed only while the product has never been published (`canChangeProductSlug`). */
  slug?: string | undefined;
}

export interface ProductListFilter {
  status?: ProductStatus | undefined;
  /** Clamped to 1..`PRODUCT_PAGE_LIMIT_MAX`; defaults to `PRODUCT_PAGE_LIMIT_DEFAULT`. */
  limit?: number | undefined;
  /** Opaque cursor from a previous page's `nextCursor`. */
  cursor?: string | null | undefined;
}

/** One keyset page. `nextCursor` is null on the last page. */
export interface ProductListPage {
  items: ProductRow[];
  nextCursor: string | null;
}

/** Maximum page size the API may ask for (docs/M2_DESIGN.md section 7.1). */
export const PRODUCT_PAGE_LIMIT_MAX = 100;
export const PRODUCT_PAGE_LIMIT_DEFAULT = 50;

/**
 * Status transitions a merchant may request (docs/M2_DESIGN.md section 5.3). Repeating the current
 * status is always accepted as a no-op; anything not listed is `INVALID_STATE_TRANSITION`.
 * `archived` has no direct way back to `published`: restore to `draft`, review, publish - and the
 * publish step re-checks the verified-asset precondition.
 */
export const ALLOWED_PRODUCT_TRANSITIONS: Readonly<
  Record<ProductStatus, readonly ProductStatus[]>
> = {
  draft: ['published', 'archived'],
  published: ['draft', 'archived'],
  archived: ['draft'],
};

/** Whether `from -> to` is allowed (same status counts as allowed). */
export function canTransitionProduct(from: ProductStatus, to: ProductStatus): boolean {
  return from === to || ALLOWED_PRODUCT_TRANSITIONS[from].includes(to);
}

/**
 * The slug is editable only while the product has never been published. `published_at` is set on
 * the FIRST publish and never cleared, so this is the one rule the API and the web form apply.
 */
export function canChangeProductSlug(publishedAt: Date | string | null | undefined): boolean {
  return publishedAt === null || publishedAt === undefined;
}

const PRODUCT_CONFLICTS = { products_store_id_slug_unique: 'slug' } as const;

/**
 * CHECK constraints that could reach a client. Backstop only: the API validates price and currency
 * in zod, so a hit here means a validator and a constraint disagree (M2 design section 5.3).
 */
const PRODUCT_CHECKS = {
  products_price_minor_nonnegative_check: 'priceMinor',
  products_currency_iso4217_check: 'currency',
} as const;

const WRITE_ERRORS = {
  unique: PRODUCT_CONFLICTS,
  check: PRODUCT_CHECKS,
  rlsAsForbidden: true,
} as const;

/** Every product column; the merchant dashboard is allowed to see all of them. */
function selectForStore(scope: StoreScope) {
  return scope.tx.select().from(products);
}

function tenant(scope: StoreScope) {
  return eq(products.storeId, scope.storeId);
}

export const CURSOR_SEPARATOR = '|';
/** `2026-12-14T17:59:07.123456Z` - the canonical form `CURSOR_AT` produces and decoding accepts. */
export const CURSOR_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** `VALIDATION_FAILED` `{ field: 'cursor' }`; shared with `publicCatalogRepository`. */
export function invalidCursor(): never {
  throw new AppError('VALIDATION_FAILED', 'cursor is not valid', {
    details: { field: 'cursor' },
  });
}

/**
 * `created_at` rendered with MICROSECOND precision, in UTC, in a form that parses back to exactly
 * the same instant whatever the session's `DateStyle` is.
 *
 * Drizzle maps `timestamptz` to a JS `Date`, which is millisecond-precision, so a cursor built from
 * the mapped value rounds DOWN and `(created_at, id) > (cursor, id)` then re-includes the boundary
 * row on the next page - a duplicate at best, and a cursor that never advances when a whole page
 * shares one millisecond. Rows created in a loop or a seed routinely share one.
 */
const CURSOR_AT = sql<string>`to_char(${products.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** A keyset position on `(created_at, id)`. `cursorAt` is the microsecond-precision text form. */
export interface ProductCursorPosition {
  cursorAt: string;
  id: string;
}

/** Encode a keyset position as an opaque token. Opaque on purpose: it is not an API contract. */
export function encodeProductCursor(position: ProductCursorPosition): string {
  return Buffer.from(`${position.cursorAt}${CURSOR_SEPARATOR}${position.id}`, 'utf8').toString(
    'base64url',
  );
}

/** Decode a cursor, or throw `VALIDATION_FAILED` `{ field: 'cursor' }` when it is not one of ours. */
export function decodeProductCursor(cursor: string): ProductCursorPosition {
  const invalid = invalidCursor;
  let decoded: string;
  try {
    decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    return invalid();
  }
  const separator = decoded.indexOf(CURSOR_SEPARATOR);
  if (separator <= 0) return invalid();
  const cursorAt = decoded.slice(0, separator);
  const id = decoded.slice(separator + 1);
  // Both halves are interpolated into SQL as bind parameters, but they are also cast there
  // (`::timestamptz`, `::uuid`), so a malformed cursor would be a 500 rather than a 400 without
  // this check.
  if (!CURSOR_AT_PATTERN.test(cursorAt) || !UUID_PATTERN.test(id)) return invalid();
  return { cursorAt, id };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `(created_at, id) > cursor`, shared by this repository and `publicCatalogRepository`. */
export function productCursorCondition(cursor: string): SQL {
  const after = decodeProductCursor(cursor);
  return sql`(${products.createdAt}, ${products.id}) > (${after.cursorAt}::timestamptz, ${after.id}::uuid)`;
}

/**
 * Dashboard list, keyset-paginated on `(created_at, id)` ascending - the same order
 * `storesRepository` uses, and stable under concurrent inserts in a way `OFFSET` is not.
 */
async function list(scope: StoreScope, filter: ProductListFilter = {}): Promise<ProductListPage> {
  const limit = Math.min(
    Math.max(filter.limit ?? PRODUCT_PAGE_LIMIT_DEFAULT, 1),
    PRODUCT_PAGE_LIMIT_MAX,
  );
  const conditions = [tenant(scope)];
  if (filter.status !== undefined) conditions.push(eq(products.status, filter.status));
  if (filter.cursor !== undefined && filter.cursor !== null && filter.cursor !== '') {
    conditions.push(productCursorCondition(filter.cursor));
  }
  const rows = await scope.tx
    .select({ ...getTableColumns(products), cursorAt: CURSOR_AT })
    .from(products)
    .where(and(...conditions))
    .orderBy(asc(products.createdAt), asc(products.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    // `cursorAt` is a pagination implementation detail and never part of a row the caller sees.
    items: page.map(({ cursorAt: _cursorAt, ...row }) => row),
    nextCursor: rows.length > limit && last ? encodeProductCursor(last) : null,
  };
}

/** One product of the scoped store, or null when it does not exist / RLS hides it (404 upstream). */
async function getById(scope: StoreScope, productId: string): Promise<ProductRow | null> {
  const rows = await selectForStore(scope)
    .where(and(tenant(scope), eq(products.id, productId)))
    .limit(1);
  return rows[0] ?? null;
}

async function getBySlug(scope: StoreScope, slug: string): Promise<ProductRow | null> {
  const rows = await selectForStore(scope)
    .where(and(tenant(scope), eq(products.slug, slug)))
    .limit(1);
  return rows[0] ?? null;
}

/** The scoped store's ISO-4217 code. The caller never supplies a product currency. */
async function storeCurrency(scope: StoreScope): Promise<string> {
  const rows = await scope.tx
    .select({ currency: stores.currency })
    .from(stores)
    .where(eq(stores.id, scope.storeId))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error('productsRepository: the scoped store is not visible');
  return row.currency;
}

/** How many assets of this product are `verified`: the publish precondition (ADR-0012). */
async function countVerifiedAssets(scope: StoreScope, productId: string): Promise<number> {
  const rows = await scope.tx
    .select({ count: sql<string>`count(*)::text` })
    .from(productAssets)
    .where(
      and(
        eq(productAssets.storeId, scope.storeId),
        eq(productAssets.productId, productId),
        eq(productAssets.state, 'verified'),
      ),
    );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Create a draft product in the scoped store. `storeId` and `currency` both come from the server:
 * the tenant from the scope, the unit from the store row. A taken slug is `CONFLICT`
 * `{ field: 'slug' }` (before M2 it was an unmapped 23505, i.e. a 500).
 */
async function create(
  scope: StoreScope,
  input: NewProductInput,
  actor: AuditActor = {},
): Promise<ProductRow> {
  const currency = await storeCurrency(scope);
  let inserted: { id: string } | undefined;
  try {
    const rows = await scope.tx
      .insert(products)
      .values({
        storeId: scope.storeId,
        slug: input.slug,
        title: input.title,
        description: input.description ?? '',
        priceMinor: input.priceMinor,
        currency,
        status: 'draft',
      })
      .returning({ id: products.id });
    inserted = rows[0];
  } catch (error) {
    translatePgError(error, WRITE_ERRORS);
  }
  if (!inserted) throw new Error('products insert returned no row');
  const created = await getById(scope, inserted.id);
  if (!created) throw new Error('created product is not visible to its creator');
  await auditEventsRepository.record(scope, {
    action: 'product.create',
    resourceId: created.id,
    actorId: actor.userId ?? null,
    ipHash: actor.ipHash ?? null,
    metadata: { slug: created.slug, currency: created.currency },
  });
  return created;
}

/**
 * Field update by the merchant. `status` is NOT handled here - it goes through `transition`, so the
 * publish precondition can never be bypassed by a field patch. `currency` is immutable.
 * A product the caller cannot see is `null` (404 upstream, no existence leak).
 */
async function update(
  scope: StoreScope,
  productId: string,
  patch: ProductPatch,
  actor: AuditActor = {},
): Promise<ProductRow | null> {
  const current = await getById(scope, productId);
  if (!current) return null;

  const set: Partial<typeof products.$inferInsert> = {};
  if (patch.title !== undefined) set.title = patch.title;
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.priceMinor !== undefined) set.priceMinor = patch.priceMinor;
  if (patch.slug !== undefined && patch.slug !== current.slug) {
    if (!canChangeProductSlug(current.publishedAt)) {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        'the slug is fixed once the product has been published',
        { details: { field: 'slug', reason: 'published_before', status: current.status } },
      );
    }
    set.slug = patch.slug;
  }
  if (Object.keys(set).length === 0) return current;
  const fields = Object.keys(set);
  set.updatedAt = new Date();

  let updated: { id: string } | undefined;
  try {
    const rows = await scope.tx
      .update(products)
      .set(set)
      .where(and(tenant(scope), eq(products.id, productId)))
      .returning({ id: products.id });
    updated = rows[0];
  } catch (error) {
    translatePgError(error, WRITE_ERRORS);
  }
  if (!updated) {
    // The row was visible a moment ago but RLS filtered the UPDATE to zero rows.
    throw new AppError('FORBIDDEN', 'the caller may not edit this product', {
      details: { reason: 'rls' },
    });
  }
  await auditEventsRepository.record(scope, {
    action: 'product.update',
    resourceId: productId,
    actorId: actor.userId ?? null,
    ipHash: actor.ipHash ?? null,
    metadata: { fields, slug: set.slug ?? current.slug },
  });
  return getById(scope, productId);
}

/**
 * Lifecycle move. Asking for the current status again is a no-op. Publishing requires at least one
 * `verified` asset - a `pending` upload is not bytes anyone has checked and a `quarantined` one
 * failed - and that is `UNPROCESSABLE` (422), not a conflict: the request is well formed, the
 * product is simply not ready. `published_at` is stamped on the first publish and never cleared.
 */
async function transition(
  scope: StoreScope,
  productId: string,
  status: ProductStatus,
  actor: AuditActor = {},
): Promise<ProductRow | null> {
  const current = await getById(scope, productId);
  if (!current) return null;
  if (current.status === status) return current;
  if (!canTransitionProduct(current.status, status)) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      `a product cannot go from ${current.status} to ${status}`,
      { details: { field: 'status', from: current.status, to: status } },
    );
  }
  if (status === 'published') {
    const verified = await countVerifiedAssets(scope, productId);
    if (verified === 0) {
      throw new AppError(
        'UNPROCESSABLE',
        'a product needs at least one verified file before it can be published',
        { details: { field: 'status', reason: 'verified_asset_required', verifiedAssets: 0 } },
      );
    }
  }

  const set: Partial<typeof products.$inferInsert> = { status, updatedAt: new Date() };
  if (status === 'published' && current.publishedAt === null) set.publishedAt = new Date();

  let updated: { id: string } | undefined;
  try {
    const rows = await scope.tx
      .update(products)
      .set(set)
      .where(and(tenant(scope), eq(products.id, productId)))
      .returning({ id: products.id });
    updated = rows[0];
  } catch (error) {
    translatePgError(error, WRITE_ERRORS);
  }
  if (!updated) {
    throw new AppError('FORBIDDEN', 'the caller may not edit this product', {
      details: { reason: 'rls' },
    });
  }
  await auditEventsRepository.record(scope, {
    action: `product.${statusTransitionVerb(current.status, status)}`,
    resourceId: productId,
    actorId: actor.userId ?? null,
    ipHash: actor.ipHash ?? null,
    metadata: { from: current.status, to: status, slug: current.slug },
  });
  return getById(scope, productId);
}

export const productsRepository = {
  list,
  getById,
  getBySlug,
  create,
  update,
  transition,
  countVerifiedAssets,
} as const;
