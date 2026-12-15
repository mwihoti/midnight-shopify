/**
 * The `vc_cart` cookie codec (M2 design §7.4, §8.3). Pure functions only: no `next/headers`, no
 * API call, no React — the cart page and the cart server actions do the I/O, this module decides
 * what a cookie means and what may be written back. `cookie.test.ts` covers it under
 * `environment: 'node'`, which is the only environment `apps/web` has.
 *
 * Every bound and every name comes from `@veilcommerce/shared` (`CART_COOKIE_NAME`,
 * `CART_COOKIE_VERSION`, `CART_COOKIE_MAX_BYTES`, `MAX_CART_LINES`, `MAX_LINE_QUANTITY`,
 * `cartCookieSchema`) and never from a literal here: the quote endpoint validates the very same
 * schema, so a cart this module is willing to write is a cart the server is willing to cost.
 *
 * Three properties this file exists to guarantee:
 *
 * 1. **Nothing in the cookie is trusted.** It is a public, non-`HttpOnly` cookie that a buyer can
 *    edit by hand. It carries slugs and quantities only — no price, no id, no total — and a cookie
 *    that fails to parse is discarded rather than repaired, so a tampered value degrades to an
 *    empty cart instead of a half-read one. Totals always come from
 *    `POST /v1/public/stores/:slug/cart/quote`.
 * 2. **`cartCookieSchema` rejects duplicate product slugs**, so {@link addCartLine} merges
 *    quantities before anything is written. Writing a duplicate would produce a cookie the quote
 *    endpoint answers `400` to, i.e. a cart nobody can check out.
 * 3. **A cart belongs to exactly one store** (plan §4). A cookie naming another store is not
 *    adopted for the path's store: {@link decodeCartCookie} reports `other_store` and the caller
 *    starts an empty cart for the store actually being viewed.
 *
 * A failed mutation returns a reason, never a throw: a buyer who hits the 100-line cap or the
 * 4 KB ceiling must see a sentence, not an error boundary.
 */
import {
  CART_COOKIE_MAX_BYTES,
  CART_COOKIE_NAME,
  CART_COOKIE_VERSION,
  type CartCookie,
  type CartLine,
  cartCookieSchema,
  MAX_CART_LINES,
  MAX_LINE_QUANTITY,
  productSlugSchema,
} from '@veilcommerce/shared';

/** Thirty days. Long enough to survive a browser restart, short enough to expire a stale cart. */
export const CART_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/**
 * Cookie attributes from M2 design §7.4: `SameSite=Lax` (a cross-site navigation must still show
 * the buyer's own cart), `Path=/`, and deliberately **not** `HttpOnly` — a later client island is
 * allowed to read the line count. `Secure` follows the deployment's own scheme so a plain-HTTP
 * local development server can still set it.
 */
export function cartCookieAttributes(appBaseUrl: string): {
  name: string;
  path: string;
  sameSite: 'lax';
  httpOnly: false;
  secure: boolean;
  maxAge: number;
} {
  return {
    name: CART_COOKIE_NAME,
    path: '/',
    sameSite: 'lax',
    httpOnly: false,
    secure: appBaseUrl.startsWith('https://'),
    maxAge: CART_COOKIE_MAX_AGE_SECONDS,
  };
}

/**
 * Why a cookie was not adopted.
 *
 * - `absent` — no cookie at all, the ordinary first visit.
 * - `malformed` — not JSON, or JSON that is not an object.
 * - `too_large` — over {@link CART_COOKIE_MAX_BYTES}; refused before `JSON.parse` so a hostile
 *   cookie cannot make the page parse an arbitrarily large document.
 * - `stale_version` — a `v` this build does not understand (a future shape, or a downgrade).
 * - `invalid` — shaped like a cart but refused by `cartCookieSchema`: an unknown key, a bad slug,
 *   a duplicate product, a quantity over `MAX_LINE_QUANTITY`, more than `MAX_CART_LINES` lines.
 * - `other_store` — a valid cart belonging to a different store than the path's.
 */
export type CartDecodeFailure =
  'absent' | 'malformed' | 'too_large' | 'stale_version' | 'invalid' | 'other_store';

export type CartDecodeResult =
  | { readonly ok: true; readonly cart: CartCookie }
  | { readonly ok: false; readonly reason: CartDecodeFailure };

/** Why a write was refused. Each maps to a sentence in `lib/cart/routes.ts`. */
export type CartMutationFailure =
  'invalid_product' | 'invalid_quantity' | 'line_limit' | 'quantity_limit' | 'too_large';

export type CartMutationResult =
  | { readonly ok: true; readonly cart: CartCookie }
  | { readonly ok: false; readonly reason: CartMutationFailure };

export type CartEncodeResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: 'too_large' | 'invalid' };

/** UTF-8 length, not `String.length`: a slug is ASCII but the ceiling is in bytes. */
export function cookieByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A cart with no lines for `storeSlug`. Valid under `cartCookieSchema`; the quote refuses it. */
export function emptyCart(storeSlug: string): CartCookie {
  return { v: CART_COOKIE_VERSION, storeSlug, lines: [] };
}

/**
 * Read the cookie for the store currently being viewed. The `storeSlug` argument is the slug from
 * the URL, already validated by `parsePublicSlugParam`; it is compared with the cookie's own
 * `storeSlug` rather than overwritten, because adopting another store's lines would price products
 * the buyer never chose.
 */
export function decodeCartCookie(value: string | undefined, storeSlug: string): CartDecodeResult {
  if (value === undefined || value === '') return { ok: false, reason: 'absent' };
  if (cookieByteLength(value) > CART_COOKIE_MAX_BYTES) return { ok: false, reason: 'too_large' };

  let json: unknown;
  try {
    json = JSON.parse(value) as unknown;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!isRecord(json)) return { ok: false, reason: 'malformed' };
  // Checked before the schema so a version bump reports itself instead of hiding inside a generic
  // `invalid`: the cookie is then discarded, which is the whole point of carrying `v`.
  if (json['v'] !== CART_COOKIE_VERSION) return { ok: false, reason: 'stale_version' };

  const parsed = cartCookieSchema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: 'invalid' };
  if (parsed.data.storeSlug !== storeSlug) return { ok: false, reason: 'other_store' };
  return { ok: true, cart: parsed.data };
}

/**
 * The cart to render or mutate: the cookie's own cart when it is valid for this store, an empty
 * cart otherwise. Every failure is the same answer — an unreadable cart is an empty cart, never a
 * partially trusted one.
 */
export function readCartCookie(value: string | undefined, storeSlug: string): CartCookie {
  const decoded = decodeCartCookie(value, storeSlug);
  return decoded.ok ? decoded.cart : emptyCart(storeSlug);
}

/**
 * Serialise for `Set-Cookie`. Validates against `cartCookieSchema` first, so a duplicate line or
 * an out-of-range quantity can never reach the browser, and refuses anything over
 * {@link CART_COOKIE_MAX_BYTES} rather than truncating it (truncation would be silent data loss,
 * and a truncated JSON document fails to parse on the next read anyway).
 *
 * Next percent-encodes the value on `cookies().set` and decodes it on `cookies().get`, so the
 * ceiling here is measured on the JSON the two sides agree on.
 */
export function encodeCartCookie(cart: CartCookie): CartEncodeResult {
  const parsed = cartCookieSchema.safeParse(cart);
  if (!parsed.success) return { ok: false, reason: 'invalid' };
  const value = JSON.stringify(parsed.data);
  if (cookieByteLength(value) > CART_COOKIE_MAX_BYTES) return { ok: false, reason: 'too_large' };
  return { ok: true, value };
}

/** Total units in the cart, for the "N items" line. */
export function cartItemCount(cart: CartCookie): number {
  return cart.lines.reduce((count, line) => count + line.quantity, 0);
}

export function findCartLine(cart: CartCookie, productSlug: string): CartLine | undefined {
  return cart.lines.find((line) => line.productSlug === productSlug);
}

/**
 * A quantity typed into a form. Returns `undefined` for anything that is not an integer within
 * 1..{@link MAX_LINE_QUANTITY}; `'1.5'`, `'1e3'`, `'  '` and `'-2'` all fail rather than being
 * coerced, because a silently rounded quantity is a silently wrong total.
 */
export function parseQuantityInput(value: string): number | undefined {
  const trimmed = value.trim();
  if (!/^[0-9]+$/.test(trimmed)) return undefined;
  const quantity = Number(trimmed);
  if (!Number.isSafeInteger(quantity)) return undefined;
  if (quantity < 1 || quantity > MAX_LINE_QUANTITY) return undefined;
  return quantity;
}

function validLine(productSlug: string, quantity: number): CartMutationFailure | undefined {
  if (!productSlugSchema.safeParse(productSlug).success) return 'invalid_product';
  if (!Number.isSafeInteger(quantity) || quantity < 1) return 'invalid_quantity';
  if (quantity > MAX_LINE_QUANTITY) return 'quantity_limit';
  return undefined;
}

/**
 * Add `quantity` of `productSlug`, **merging** with an existing line instead of appending a second
 * one: `cartCookieSchema` and `computeCartTotal` both reject duplicate products, so merging is the
 * UI's job (M2 design §7.4). A merge that would exceed `MAX_LINE_QUANTITY` is refused with
 * `quantity_limit` rather than clamped — the buyer asked for a number and gets told it is too big.
 */
export function addCartLine(
  cart: CartCookie,
  productSlug: string,
  quantity: number,
): CartMutationResult {
  const invalid = validLine(productSlug, quantity);
  if (invalid !== undefined) return { ok: false, reason: invalid };

  const existing = findCartLine(cart, productSlug);
  if (existing === undefined) {
    if (cart.lines.length >= MAX_CART_LINES) return { ok: false, reason: 'line_limit' };
    return { ok: true, cart: { ...cart, lines: [...cart.lines, { productSlug, quantity }] } };
  }
  const merged = existing.quantity + quantity;
  if (merged > MAX_LINE_QUANTITY) return { ok: false, reason: 'quantity_limit' };
  return {
    ok: true,
    cart: {
      ...cart,
      lines: cart.lines.map((line) =>
        line.productSlug === productSlug ? { productSlug, quantity: merged } : line,
      ),
    },
  };
}

/**
 * Set a line to an exact quantity. A product that is not in the cart is a no-op rather than an
 * insert: the form that posts this was rendered from a cart that still held the line, so a missing
 * line means it was removed in another tab, and re-adding it would resurrect it behind the buyer.
 */
export function setCartLineQuantity(
  cart: CartCookie,
  productSlug: string,
  quantity: number,
): CartMutationResult {
  const invalid = validLine(productSlug, quantity);
  if (invalid !== undefined) return { ok: false, reason: invalid };
  return {
    ok: true,
    cart: {
      ...cart,
      lines: cart.lines.map((line) =>
        line.productSlug === productSlug ? { productSlug, quantity } : line,
      ),
    },
  };
}

/** Drop a line. Removing something that is not there is success, so a double submit is harmless. */
export function removeCartLine(cart: CartCookie, productSlug: string): CartCookie {
  return { ...cart, lines: cart.lines.filter((line) => line.productSlug !== productSlug) };
}
