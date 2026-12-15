/**
 * Store request bodies and DTOs (M1 design §4.2): `POST /v1/stores`, `PATCH /v1/stores/:id`, the
 * sanitised `theme_json` token set and the merchant / public projections.
 */
import { z } from 'zod';

import {
  currencyCodeSchema,
  emailSchema,
  storeSlugSchema,
  uuidSchema,
  type Uuid,
} from '../schemas.js';
import { type MembershipRole } from './accounts.js';
import { type PublicProductListDto } from './products.js';

/**
 * Store lifecycle. Mirrors `STORE_STATUSES` in `packages/db` (the Postgres enum `store_status`);
 * keep the two lists identical. Only `published` stores are visible on `/s/[slug]`.
 */
export const STORE_STATUSES = ['draft', 'published', 'archived'] as const;
export type StoreStatus = (typeof STORE_STATUSES)[number];
export const storeStatusSchema = z.enum(STORE_STATUSES);

/** A user's role relative to a store (their membership role in the owning organisation). */
export type StoreRole = MembershipRole;

export const STORE_NAME_MIN_LENGTH = 1;
export const STORE_NAME_MAX_LENGTH = 120;
export const STORE_DESCRIPTION_MAX_LENGTH = 500;

export const storeNameSchema = z
  .string()
  .trim()
  .min(STORE_NAME_MIN_LENGTH, 'store name must not be empty')
  .max(STORE_NAME_MAX_LENGTH, `store name must be at most ${STORE_NAME_MAX_LENGTH} characters`);

export const storeDescriptionSchema = z
  .string()
  .trim()
  .max(
    STORE_DESCRIPTION_MAX_LENGTH,
    `description must be at most ${STORE_DESCRIPTION_MAX_LENGTH} characters`,
  );

/** `#rrggbb`, normalised to lowercase; no shorthand, no alpha, no named colours. */
export const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/;
export const hexColorSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(HEX_COLOR_PATTERN, 'must be a #rrggbb colour');

/**
 * Sanitised theme tokens stored in `stores.theme_json`. Strict: unknown keys are rejected rather
 * than stripped, so arbitrary JSON can never be persisted and later rendered into a storefront.
 */
export const storeThemeSchema = z.strictObject({
  accentColor: hexColorSchema.optional(),
});
export type StoreTheme = z.infer<typeof storeThemeSchema>;

export const createStoreBodySchema = z.object({
  name: storeNameSchema,
  slug: storeSlugSchema,
  currency: currencyCodeSchema.default('USD'),
  /** Defaults (server-side) to the caller's only organisation; required when they have several. */
  orgId: uuidSchema.optional(),
});
export type CreateStoreBody = z.infer<typeof createStoreBodySchema>;
export type CreateStoreBodyInput = z.input<typeof createStoreBodySchema>;

const updateStoreFieldsSchema = z.object({
  name: storeNameSchema.optional(),
  /** `null` clears the description. */
  description: storeDescriptionSchema.nullable().optional(),
  /** `null` clears the support address. */
  supportEmail: emailSchema.nullable().optional(),
  themeJson: storeThemeSchema.optional(),
  /** Accepted by the schema; the API refuses it unless the store is still `draft`. */
  slug: storeSlugSchema.optional(),
  status: storeStatusSchema.optional(),
});

export const UPDATE_STORE_FIELDS = Object.keys(
  updateStoreFieldsSchema.shape,
) as readonly (keyof z.infer<typeof updateStoreFieldsSchema>)[];

/** Partial update; at least one field must be present (`null` counts, `undefined` does not). */
export const updateStoreBodySchema = updateStoreFieldsSchema.refine(
  (body) => Object.values(body).some((value) => value !== undefined),
  { message: `at least one of ${UPDATE_STORE_FIELDS.join(', ')} is required` },
);
export type UpdateStoreBody = z.infer<typeof updateStoreBodySchema>;
export type UpdateStoreBodyInput = z.input<typeof updateStoreBodySchema>;

// ---------------------------------------------------------------------------
// DTOs (M1 design §4.2). Dates are ISO-8601 UTC strings.
// ---------------------------------------------------------------------------

/** Merchant-facing projection returned by `/v1/stores*`; `role` is the caller's role. */
export interface StoreDto {
  id: Uuid;
  orgId: Uuid;
  slug: string;
  name: string;
  status: StoreStatus;
  currency: string;
  description: string | null;
  supportEmail: string | null;
  themeJson: StoreTheme;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  role: StoreRole;
}

/** `GET /v1/stores` response. */
export interface StoreListDto {
  items: StoreDto[];
}

/**
 * Public projection for `GET /v1/public/stores/:slug`: no ids, no organisation, no timestamps.
 *
 * `products` is the FIRST PAGE of the published catalogue, inlined so a storefront landing page is
 * one request rather than two (M2 design §7.2). It is exactly the body
 * `GET /v1/public/stores/:slug/products` returns — the same `PublicProductSummaryDto` and the same
 * `{ items, nextCursor }` pagination convention, maximum 100 — so a client that needs the next page
 * follows `nextCursor` on that route instead of growing a second shape here.
 *
 * Like the store itself, a summary carries NO id of any kind: the store id that
 * `storesRepository.findPublishedBySlug` returns is a server-side bridge to the catalogue scope and
 * must never be serialised, and `listPublishedProducts` drops the product id before returning. An
 * integration test asserts the published-store body contains neither.
 */
export interface PublicStoreDto {
  slug: string;
  name: string;
  description: string | null;
  currency: string;
  themeJson: StoreTheme;
  supportEmail: string | null;
  products: PublicProductListDto;
}
