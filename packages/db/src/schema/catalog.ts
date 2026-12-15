/**
 * Catalogue tables (plan section 4: products, product_assets).
 *
 * `product_assets.store_id` is denormalised and enforced by a composite FK
 * `(product_id, store_id) -> products(id, store_id)` so a child row can never point at a
 * product in another tenant, even if application code passes the wrong store id.
 *
 * M2 (drizzle/0006_catalog_assets_public_scope.sql, docs/M2_DESIGN.md section 5.1) adds the upload
 * quarantine state machine to `product_assets`: `state`, `quarantine_reason`, `intent_expires_at`,
 * `verified_at` and `updated_at`, and makes `content_hash` / `size_bytes` nullable because they are
 * unknown while an upload is `pending`. A CHECK requires both of them once `state = 'verified'`.
 *
 * There is NO product delete path: `order_items_product_store_fk` is `ON DELETE restrict` and
 * `product_assets` cascades from `products`, so deleting a sold product would orphan
 * `order_items.asset_version`. Archive only.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import {
  CURRENCY_CHECK_PATTERN,
  createdAt,
  timestamptz,
  updatedAt,
  uuidPrimaryKey,
} from './columns.js';
import { assetStateEnum, productStatusEnum } from './enums.js';
import { stores } from './stores.js';

export const products = pgTable(
  'products',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    /** Merchant-authored; sanitised before rendering (plan section 9). */
    description: text('description').notNull().default(''),
    /** Fiat price in integer minor units (cents). bigint to match `@veilcommerce/shared` money. */
    priceMinor: bigint('price_minor', { mode: 'bigint' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    status: productStatusEnum('status').notNull().default('draft'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    publishedAt: timestamptz('published_at'),
  },
  (t) => [
    unique('products_store_id_slug_unique').on(t.storeId, t.slug),
    // Target for composite tenant FKs from child tables.
    unique('products_id_store_id_unique').on(t.id, t.storeId),
    index('products_store_id_status_idx').on(t.storeId, t.status),
    check('products_price_minor_nonnegative_check', sql`${t.priceMinor} >= 0`),
    check('products_currency_iso4217_check', sql`${t.currency} ~ ${CURRENCY_CHECK_PATTERN}`),
  ],
);

export const productAssets = pgTable(
  'product_assets',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').notNull(),
    /**
     * Private object-storage key (Cloudflare R2). NEVER exposed to clients; downloads go through
     * entitlement checks and short-lived signed URLs (plan section 6, step 6).
     */
    objectKey: text('object_key').notNull(),
    /**
     * Monotonic per product (`max(version) + 1`, allocated under a row lock on the product);
     * order_items freeze the version they were sold with. Monotonic but NOT gapless: an abandoned
     * upload intent burns a number because the object key is fixed before the bytes are PUT.
     */
    version: integer('version').notNull(),
    /**
     * Lower-case hex SHA-256 the server computed by reading the stored object back. NULL while
     * `state = 'pending'` (the bytes are not trusted yet) and when an upload was quarantined.
     */
    contentHash: text('content_hash'),
    /** Size of the stored object as the server measured it. NULL until verification. */
    sizeBytes: bigint('size_bytes', { mode: 'bigint' }),
    contentType: text('content_type').notNull().default('application/octet-stream'),
    /** Original filename shown to the buyer (merchant supplied, sanitised). */
    fileName: text('file_name').notNull(),
    /** Upload quarantine state (M2). Only `verified` permits publishing the product. */
    state: assetStateEnum('state').notNull().default('pending'),
    /**
     * Machine-readable reason code for `state = 'quarantined'` (e.g. `signature_mismatch`,
     * `size_exceeded`, `object_missing`). NEVER raw bytes, a provider payload or a filename.
     */
    quarantineReason: text('quarantine_reason'),
    /** When the upload intent for a `pending` row stops being usable; cleared on verification. */
    intentExpiresAt: timestamptz('intent_expires_at'),
    verifiedAt: timestamptz('verified_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: 'product_assets_product_store_fk',
      columns: [t.productId, t.storeId],
      foreignColumns: [products.id, products.storeId],
    }).onDelete('cascade'),
    unique('product_assets_product_id_version_unique').on(t.productId, t.version),
    unique('product_assets_object_key_unique').on(t.objectKey),
    unique('product_assets_id_store_id_unique').on(t.id, t.storeId),
    index('product_assets_store_id_product_id_idx').on(t.storeId, t.productId),
    // Supports the publish precondition "this product has at least one verified asset".
    index('product_assets_product_state_idx').on(t.productId, t.state),
    check('product_assets_version_positive_check', sql`${t.version} > 0`),
    check('product_assets_size_nonnegative_check', sql`${t.sizeBytes} >= 0`),
    // `NULL ~ pattern` is NULL, which satisfies a CHECK, so this still only constrains real digests.
    check('product_assets_content_hash_sha256_check', sql`${t.contentHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'product_assets_verified_requires_hash_and_size_check',
      sql`${t.state} <> 'verified' OR (${t.contentHash} IS NOT NULL AND ${t.sizeBytes} IS NOT NULL)`,
    ),
    check(
      'product_assets_quarantine_reason_check',
      sql`${t.quarantineReason} IS NULL OR ${t.state} = 'quarantined'`,
    ),
  ],
);
