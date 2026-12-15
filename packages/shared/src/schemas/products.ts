/**
 * Product and product-asset request bodies and DTOs (M2 design §6). These serve the merchant routes
 * `GET|POST /v1/stores/:id/products`, `GET|PATCH /v1/stores/:id/products/:productId`,
 * `GET /v1/stores/:id/products/:productId/assets`,
 * `POST /v1/stores/:id/products/:productId/assets/upload-intent` and the public reads
 * `GET /v1/public/stores/:slug/products[/:productSlug]` (M2 design §7.1, §7.2).
 *
 * Two rules in this file are load-bearing and must not be relaxed:
 *
 * 1. **Titles, descriptions and file names are PLAIN TEXT.** They are stored exactly as submitted
 *    and rendered as text — never as HTML, never through `dangerouslySetInnerHTML`, never through
 *    any other markup path. M2 design §6 meets plan §9's "sanitise merchant-authored content" by
 *    having no markup path at all. They are the first untrusted merchant content to reach a public
 *    page (THREAT_MODEL T14) and CSP is still report-only, so there is no backstop.
 * 2. **No DTO here may carry an object key, a content hash or any identifier on a public surface.**
 *    `product_assets.object_key` is a private bucket key (see the table COMMENT in
 *    `packages/db/drizzle/0001_rls_tenant_roles.sql`); M2 ships no code path that returns asset
 *    bytes or an asset address to anyone.
 *
 * Request bodies use `z.object`, so unknown keys are stripped (the established convention in
 * `schemas/stores.ts`); nested objects use `z.strictObject`, so unknown keys are rejected rather
 * than silently accepted into stored or rendered data.
 */
import { z } from 'zod';

import { minorUnitsSchema } from '../money.js';
import { productSlugSchema, type Uuid } from '../schemas.js';

/**
 * Product lifecycle. Mirrors `PRODUCT_STATUSES` in `packages/db/src/schema/enums.ts` (the Postgres
 * enum `product_status`); keep the two lists identical. Only `published` products are visible on
 * `/s/[slug]`, and publishing additionally requires at least one `verified` asset (M2 design §5.3).
 */
export const PRODUCT_STATUSES = ['draft', 'published', 'archived'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];
export const productStatusSchema = z.enum(PRODUCT_STATUSES);

/**
 * Asset verification lifecycle. Mirrors `ASSET_STATES` in `packages/db/src/schema/enums.ts` (the
 * Postgres enum `asset_state`, added by migration `0006_catalog_assets_public_scope`); keep the two
 * lists identical. `pending` means no bytes are trusted yet, `verified` means the server read the
 * bytes back and the hash, size and signature all matched, `quarantined` means verification failed
 * and the object was deleted (M2 design §3.3). There is no transition out of `quarantined` in M2.
 */
export const PRODUCT_ASSET_STATES = ['pending', 'verified', 'quarantined'] as const;
export type ProductAssetState = (typeof PRODUCT_ASSET_STATES)[number];
export const productAssetStateSchema = z.enum(PRODUCT_ASSET_STATES);

export const PRODUCT_TITLE_MIN_LENGTH = 1;
export const PRODUCT_TITLE_MAX_LENGTH = 140;
export const PRODUCT_DESCRIPTION_MAX_LENGTH = 5000;

/** Plain-text product title, trimmed. Never rendered as markup (see the file header). */
export const productTitleSchema = z
  .string()
  .trim()
  .min(PRODUCT_TITLE_MIN_LENGTH, 'product title must not be empty')
  .max(
    PRODUCT_TITLE_MAX_LENGTH,
    `product title must be at most ${PRODUCT_TITLE_MAX_LENGTH} characters`,
  );

/**
 * Plain-text product description, trimmed. An empty string is valid and is how a description is
 * cleared — `products.description` is NOT NULL with a `''` default, so there is no null to send.
 */
export const productDescriptionSchema = z
  .string()
  .trim()
  .max(
    PRODUCT_DESCRIPTION_MAX_LENGTH,
    `description must be at most ${PRODUCT_DESCRIPTION_MAX_LENGTH} characters`,
  );

/**
 * Product price in integer minor units, reusing {@link minorUnitsSchema}. On the wire this is a
 * digit *string* because `priceMinor` is a `bigint` end to end and JSON cannot carry one; a bigint
 * or a safe integer is also accepted so a server-side caller can pass a parsed value straight back.
 *
 * Floating point is REJECTED outright and never rounded: `5.5` and the string `'5.00'` both fail,
 * as do negatives and anything above `MAX_MINOR_UNITS`. A decimal typed by a merchant must be
 * converted first with `decimalToMinor(value, currencyExponent(currency))` in the web layer, whose
 * default `'reject'` rounding mode refuses excess precision rather than silently losing money.
 */
export const productPriceMinorSchema = minorUnitsSchema;

/**
 * `POST /v1/stores/:id/products`.
 *
 * There is deliberately no `currency` field: the currency is taken from the scoped store, never
 * from the caller (M2 design §5.3), and it is immutable afterwards.
 *
 * Product slugs are unique **per store**, not globally, so reserved platform words are allowed here
 * (the path is nested under the store) — that is why this reuses `productSlugSchema` and not
 * `storeSlugSchema`. Note the shared 3-character minimum: `slugify()` can return a shorter string,
 * so a create form must handle an invalid suggestion rather than assume its output parses.
 */
export const createProductBodySchema = z.object({
  slug: productSlugSchema,
  title: productTitleSchema,
  description: productDescriptionSchema.default(''),
  priceMinor: productPriceMinorSchema,
});
export type CreateProductBody = z.infer<typeof createProductBodySchema>;
export type CreateProductBodyInput = z.input<typeof createProductBodySchema>;

const updateProductFieldsSchema = z.object({
  title: productTitleSchema.optional(),
  /** `''` clears the description; the column is NOT NULL, so `null` is not accepted. */
  description: productDescriptionSchema.optional(),
  priceMinor: productPriceMinorSchema.optional(),
  /** Accepted by the schema; the API refuses it once `published_at` is set (M2 design §5.3). */
  slug: productSlugSchema.optional(),
  status: productStatusSchema.optional(),
});

export const UPDATE_PRODUCT_FIELDS = Object.keys(
  updateProductFieldsSchema.shape,
) as readonly (keyof z.infer<typeof updateProductFieldsSchema>)[];

/** Partial update; at least one field must be present (`undefined` does not count as provided). */
export const updateProductBodySchema = updateProductFieldsSchema.refine(
  (body) => Object.values(body).some((value) => value !== undefined),
  { message: `at least one of ${UPDATE_PRODUCT_FIELDS.join(', ')} is required` },
);
export type UpdateProductBody = z.infer<typeof updateProductBodySchema>;
export type UpdateProductBodyInput = z.input<typeof updateProductBodySchema>;

// ---------------------------------------------------------------------------
// Asset upload intent (M2 design §3.5, §7.1)
// ---------------------------------------------------------------------------

/**
 * Content types a merchant may declare for an asset (M2 design §3.5). This is an allowlist, not a
 * filter: `complete` later sniffs the stored bytes and quarantines the asset when the signature
 * does not match the type declared here, which is what stops a `.exe` renamed to `.pdf`. Keep this
 * list identical to the signature table in `packages/storage` — a type accepted here with no
 * sniffer entry would be unverifiable.
 */
export const ASSET_CONTENT_TYPES = [
  'application/pdf',
  'application/zip',
  'application/epub+zip',
  'image/png',
  'image/jpeg',
  'audio/mpeg',
  'video/mp4',
  'text/plain',
  'text/markdown',
] as const;
export type AssetContentType = (typeof ASSET_CONTENT_TYPES)[number];

/**
 * Declared content type, lowercased before the allowlist check because MIME types are
 * case-insensitive (RFC 2045 §5.1). Parameters are **not** stripped: `application/pdf;
 * charset=utf-8` is rejected rather than reduced, so the value stored in `content_type` is always
 * exactly one of {@link ASSET_CONTENT_TYPES}.
 */
export const assetContentTypeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.enum(ASSET_CONTENT_TYPES));

export const ASSET_FILE_NAME_MAX_LENGTH = 255;

/** Unicode control characters (`\p{Cc}`) plus both path separators. */
const UNSAFE_FILE_NAME_PATTERN = /[\p{Cc}/\\]/u;

/**
 * The merchant's own file name, kept verbatim for display (M2 design §3.1). It never reaches an
 * object key: the server derives `safeFileName` for the key separately. Path separators, control
 * characters and the traversal names are refused here anyway, so a hostile name cannot reach a
 * `Content-Disposition` header or a log line in the first place.
 */
export const assetFileNameSchema = z
  .string()
  .trim()
  .min(1, 'file name must not be empty')
  .max(
    ASSET_FILE_NAME_MAX_LENGTH,
    `file name must be at most ${ASSET_FILE_NAME_MAX_LENGTH} characters`,
  )
  .refine((value) => !UNSAFE_FILE_NAME_PATTERN.test(value), {
    message: 'file name must not contain path separators or control characters',
  })
  .refine((value) => value !== '.' && value !== '..', { message: 'file name must not be . or ..' });

/**
 * Hard ceiling on a single asset, 50 MiB (M2 design §3.5). A deployment may configure a *lower*
 * `MAX_ASSET_BYTES`, and through the development upload sink the effective limit is
 * `MAX_SINK_UPLOAD_BYTES` (1 MiB), so the route re-checks the declared size against the active
 * configuration after this schema has bounded it.
 */
export const MAX_ASSET_BYTES = 52_428_800;

/**
 * Declared byte length, a JSON number because `File.size` is one and 50 MiB is far inside the safe
 * integer range. Zero is refused: an empty object has no signature to verify, so it could only ever
 * be quarantined.
 */
export const assetSizeBytesSchema = z
  .number()
  .int('sizeBytes must be an integer number of bytes')
  .min(1, 'sizeBytes must be at least 1')
  .max(MAX_ASSET_BYTES, `sizeBytes must be at most ${MAX_ASSET_BYTES}`);

/**
 * `POST /v1/stores/:id/products/:productId/assets/upload-intent`. The declared size lets the
 * browser and the driver refuse early; the authority is still the byte count the server measures
 * when it streams the stored object back in `complete` (M2 design §3.4).
 */
export const assetUploadIntentBodySchema = z.object({
  fileName: assetFileNameSchema,
  contentType: assetContentTypeSchema,
  sizeBytes: assetSizeBytesSchema,
});
export type AssetUploadIntentBody = z.infer<typeof assetUploadIntentBodySchema>;
export type AssetUploadIntentBodyInput = z.input<typeof assetUploadIntentBodySchema>;

// ---------------------------------------------------------------------------
// DTOs (M2 design §6). Dates are ISO-8601 UTC strings; `priceMinor` and `sizeBytes` are decimal
// strings because both are `bigint` in the database and `JSON.stringify` throws on a bigint. A
// mapper that forgets `.toString()` fails the zod response serializer, which surfaces as an opaque
// `500 INTERNAL`.
// ---------------------------------------------------------------------------

/** Merchant-facing product projection returned by `/v1/stores/:id/products*`. */
export interface ProductDto {
  id: Uuid;
  storeId: Uuid;
  slug: string;
  title: string;
  description: string;
  /** Integer minor units as a decimal string. */
  priceMinor: string;
  currency: string;
  status: ProductStatus;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * `GET /v1/stores/:id/products` response. The M2 pagination convention is `?cursor=&limit=` with a
 * maximum of 100 and `{ items, nextCursor }`; `nextCursor` is `null` on the last page.
 */
export interface ProductListDto {
  items: ProductDto[];
  nextCursor: string | null;
}

/**
 * Merchant-facing asset projection. `objectKey` is absent by construction and must never be added:
 * not declaring it in the response schema is the enforcement point (M2 design §7.6). `contentHash`
 * and `sizeBytes` are null while `pending`, because the server has not read the bytes yet.
 */
export interface ProductAssetDto {
  id: Uuid;
  productId: Uuid;
  version: number;
  state: ProductAssetState;
  fileName: string;
  contentType: string;
  /** Integer byte count as a decimal string; null while `pending`. */
  sizeBytes: string | null;
  /** Lowercase hex SHA-256 computed by the server; null unless `verified`. */
  contentHash: string | null;
  /** Machine-readable reason code, never raw bytes; set only when `quarantined`. */
  quarantineReason: string | null;
  intentExpiresAt: string | null;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** `GET /v1/stores/:id/products/:productId/assets` response. */
export interface ProductAssetListDto {
  items: ProductAssetDto[];
}

/**
 * Public asset projection: name, size and type as display text only. No id, no version, no object
 * key, no hash, and deliberately nothing resembling an address — a buyer who has not purchased must
 * not be able to reach the bytes, and M2 ships no download path at all.
 */
export interface PublicProductAssetDto {
  fileName: string;
  /** Integer byte count as a decimal string. */
  sizeBytes: string;
  contentType: string;
}

/**
 * Public product projection for `GET /v1/public/stores/:slug/products/:productSlug`. Following
 * `PublicStoreDto`: no ids, no organisation, no timestamps, no status (only `published` products
 * are ever returned). It MUST NOT carry `id`, `storeId`, `objectKey`, `contentHash` or any asset
 * id; `products.test.ts` freezes the key set so adding one fails.
 */
export interface PublicProductDto {
  slug: string;
  title: string;
  /** Plain text. Rendered as text, never as HTML (see the file header). */
  description: string;
  /** Integer minor units as a decimal string. */
  priceMinor: string;
  currency: string;
  assets: PublicProductAssetDto[];
}

/**
 * Public grid/card projection for `GET /v1/public/stores/:slug` and
 * `GET /v1/public/stores/:slug/products`. Same id rules as {@link PublicProductDto}.
 */
export interface PublicProductSummaryDto {
  slug: string;
  title: string;
  /** Integer minor units as a decimal string. */
  priceMinor: string;
  currency: string;
}

/** `GET /v1/public/stores/:slug/products` response. */
export interface PublicProductListDto {
  items: PublicProductSummaryDto[];
  nextCursor: string | null;
}
