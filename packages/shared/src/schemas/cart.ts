/**
 * Cart cookie and cart quote schemas (M2 design §7.4): the `vc_cart` cookie the browser holds and
 * the body of `POST /v1/public/stores/:slug/cart/quote`.
 *
 * The cart is **not** server state and it is never trusted. The cookie holds slugs and quantities
 * only — no prices, no ids, no totals. The quote endpoint re-reads every product under a public
 * store scope, refuses anything that is not `published`, refuses a currency other than the store's,
 * and computes the total with `computeCartTotal` from `@veilcommerce/commerce`. A client-supplied
 * total is never accepted and no price in this file is an input.
 *
 * Nested objects use `z.strictObject`, so a tampered or stale cookie with unknown keys is rejected
 * rather than silently stripped down to something that looks valid.
 */
import { z } from 'zod';

import { productSlugSchema, quantitySchema, storeSlugSchema } from '../schemas.js';

/** Cookie name, `SameSite=Lax`, `Path=/`, deliberately not `HttpOnly` (M2 design §7.4). */
export const CART_COOKIE_NAME = 'vc_cart';

/** Schema version carried in the cookie, so a future shape change can discard old cookies. */
export const CART_COOKIE_VERSION = 1;

/** Serialised cookie value ceiling. Over this the writer must refuse rather than truncate. */
export const CART_COOKIE_MAX_BYTES = 4096;

/**
 * Cart bounds. These MUST stay equal to `MAX_CART_LINES` and `MAX_LINE_QUANTITY` in
 * `packages/commerce/src/cart.ts`, which `computeCartTotal` enforces when it recomputes the total:
 * if the request schema and the arithmetic disagreed, a cart could pass validation and then fail
 * costing (M2 design §7.4).
 *
 * They are re-declared rather than imported because `@veilcommerce/commerce` depends on
 * `@veilcommerce/shared`, so importing them here would be a package dependency cycle. `cart.test.ts`
 * reads `packages/commerce/src/cart.ts` and asserts both literals still match, so the duplication
 * cannot drift unnoticed — the same approach `apps/api/src/test-env.ts` takes to `.env.example`.
 */
export const MAX_CART_LINES = 100;
export const MAX_LINE_QUANTITY = 10_000;

/**
 * One cart line. `quantity` reuses the shared {@link quantitySchema}, whose upper bound is already
 * {@link MAX_LINE_QUANTITY}; `cart.test.ts` pins that equality.
 *
 * A line identifies its product by slug, not by id: the cookie is public, and the public catalogue
 * is addressed by slug throughout (M2 design §7.2). The server resolves each slug to a row.
 */
export const cartLineSchema = z.strictObject({
  productSlug: productSlugSchema,
  quantity: quantitySchema,
});
export type CartLine = z.infer<typeof cartLineSchema>;

/** `computeCartTotal` refuses repeated products, so a cart that holds one is already invalid. */
function hasNoDuplicateProducts(lines: readonly { productSlug: string }[]): boolean {
  return new Set(lines.map((line) => line.productSlug)).size === lines.length;
}

const DUPLICATE_LINE_MESSAGE = 'duplicate product line; merge quantities instead';

const cartLinesSchema = z
  .array(cartLineSchema)
  .max(MAX_CART_LINES, `cart may contain at most ${MAX_CART_LINES} lines`)
  .refine(hasNoDuplicateProducts, { message: DUPLICATE_LINE_MESSAGE });

/**
 * The `vc_cart` cookie. An empty `lines` array is valid — that is a cart whose last line was just
 * removed — so the cookie parses while `computeCartTotal` still refuses to cost nothing.
 *
 * A cart holds exactly one store (plan §4): `storeSlug` is a store slug, so reserved platform words
 * are refused here even though product slugs allow them.
 */
export const cartCookieSchema = z.strictObject({
  v: z.literal(CART_COOKIE_VERSION),
  storeSlug: storeSlugSchema,
  lines: cartLinesSchema,
});
export type CartCookie = z.infer<typeof cartCookieSchema>;
export type CartCookieInput = z.input<typeof cartCookieSchema>;

/**
 * `POST /v1/public/stores/:slug/cart/quote`.
 *
 * `storeSlug` is the cookie's own idea of which store this cart belongs to. The route compares it
 * with the slug in the path and answers `400 VALIDATION_FAILED` when they differ, rather than
 * quietly quoting the path's store (M2 design §7.4). At least one line is required because
 * `computeCartTotal` rejects an empty cart.
 */
export const cartQuoteBodySchema = z.object({
  storeSlug: storeSlugSchema,
  lines: cartLinesSchema.refine((lines) => lines.length > 0, { message: 'cart is empty' }),
});
export type CartQuoteBody = z.infer<typeof cartQuoteBodySchema>;
export type CartQuoteBodyInput = z.input<typeof cartQuoteBodySchema>;

// ---------------------------------------------------------------------------
// DTOs (M2 design §6, §7.4). Every amount is a decimal string of integer minor units, because the
// totals are `bigint` and `JSON.stringify` throws on a bigint.
// ---------------------------------------------------------------------------

/**
 * One costed line. Carries the title and unit price frozen at quote time for display. No product
 * id: this is a public response, and the public catalogue exposes slugs only.
 */
export interface CartQuoteLineDto {
  productSlug: string;
  /** Plain text, rendered as text and never as HTML. */
  title: string;
  quantity: number;
  /** Integer minor units as a decimal string. */
  unitPriceMinor: string;
  /** Integer minor units as a decimal string. */
  lineTotalMinor: string;
}

/**
 * `POST /v1/public/stores/:slug/cart/quote` response: the server's own totals, computed from the
 * current product rows. `adjustmentsMinor` is always `'0'` in the MVP and exists so a later fee or
 * discount has a declared place rather than being folded invisibly into the subtotal.
 */
export interface CartQuoteDto {
  storeSlug: string;
  currency: string;
  lines: CartQuoteLineDto[];
  /** Integer minor units as a decimal string. */
  subtotalMinor: string;
  /** Integer minor units as a decimal string; always `'0'` in the MVP. */
  adjustmentsMinor: string;
  /** Integer minor units as a decimal string. */
  totalMinor: string;
  /** Sum of the line quantities. */
  itemCount: number;
}
