import {
  CART_COOKIE_MAX_BYTES,
  CART_COOKIE_NAME,
  CART_COOKIE_VERSION,
  type CartCookie,
  MAX_CART_LINES,
  MAX_LINE_QUANTITY,
} from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  addCartLine,
  CART_COOKIE_MAX_AGE_SECONDS,
  cartCookieAttributes,
  cartItemCount,
  cookieByteLength,
  decodeCartCookie,
  emptyCart,
  encodeCartCookie,
  findCartLine,
  parseQuantityInput,
  readCartCookie,
  removeCartLine,
  setCartLineQuantity,
} from './cookie';

const STORE = 'alpha-store';

function cookie(cart: unknown): string {
  return JSON.stringify(cart);
}

function cartOf(lines: readonly { productSlug: string; quantity: number }[]): CartCookie {
  return { v: CART_COOKIE_VERSION, storeSlug: STORE, lines: [...lines] };
}

describe('cartCookieAttributes', () => {
  it('is the shared name, Path=/, SameSite=Lax and NOT HttpOnly (design §7.4)', () => {
    expect(cartCookieAttributes('https://app.example')).toEqual({
      name: CART_COOKIE_NAME,
      path: '/',
      sameSite: 'lax',
      httpOnly: false,
      secure: true,
      maxAge: CART_COOKIE_MAX_AGE_SECONDS,
    });
  });

  it('drops Secure for a plain-HTTP development origin so the cookie is actually set', () => {
    expect(cartCookieAttributes('http://localhost:3000').secure).toBe(false);
  });
});

describe('encodeCartCookie', () => {
  it('round-trips a cart through decode', () => {
    const cart = cartOf([
      { productSlug: 'field-guide', quantity: 2 },
      { productSlug: 'sample-pack', quantity: 1 },
    ]);
    const encoded = encodeCartCookie(cart);
    expect(encoded).toEqual({ ok: true, value: cookie(cart) });
    if (!encoded.ok) throw new Error('unreachable');
    expect(decodeCartCookie(encoded.value, STORE)).toEqual({ ok: true, cart });
  });

  it('encodes an empty cart (the state just after the last line was removed)', () => {
    expect(encodeCartCookie(emptyCart(STORE))).toEqual({
      ok: true,
      value: cookie({ v: CART_COOKIE_VERSION, storeSlug: STORE, lines: [] }),
    });
  });

  it('refuses a cart the shared schema rejects rather than writing it', () => {
    const duplicate = cartOf([
      { productSlug: 'field-guide', quantity: 1 },
      { productSlug: 'field-guide', quantity: 1 },
    ]);
    expect(encodeCartCookie(duplicate)).toEqual({ ok: false, reason: 'invalid' });
    expect(
      encodeCartCookie(cartOf([{ productSlug: 'field-guide', quantity: MAX_LINE_QUANTITY + 1 }])),
    ).toEqual({ ok: false, reason: 'invalid' });
  });

  it(`refuses a cart serialising over CART_COOKIE_MAX_BYTES (${CART_COOKIE_MAX_BYTES}) instead of truncating`, () => {
    // 63-character slugs: the serialised document passes 4 KB well before the 100-line cap.
    const lines = Array.from({ length: MAX_CART_LINES }, (_unused, index) => ({
      productSlug: `product-${index.toString().padStart(2, '0')}-${'x'.repeat(50)}`,
      quantity: 1,
    }));
    const result = encodeCartCookie(cartOf(lines));
    expect(result).toEqual({ ok: false, reason: 'too_large' });
    expect(cookieByteLength(cookie(cartOf(lines)))).toBeGreaterThan(CART_COOKIE_MAX_BYTES);
  });
});

describe('decodeCartCookie', () => {
  it('reports an absent cookie', () => {
    expect(decodeCartCookie(undefined, STORE)).toEqual({ ok: false, reason: 'absent' });
    expect(decodeCartCookie('', STORE)).toEqual({ ok: false, reason: 'absent' });
  });

  it('reports a cookie that is not JSON', () => {
    expect(decodeCartCookie('not json at all', STORE)).toEqual({ ok: false, reason: 'malformed' });
    expect(decodeCartCookie('{"v":1,', STORE)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('reports JSON that is not an object', () => {
    for (const value of ['[]', '"alpha-store"', '42', 'null']) {
      expect(decodeCartCookie(value, STORE)).toEqual({ ok: false, reason: 'malformed' });
    }
  });

  it('reports a cookie over CART_COOKIE_MAX_BYTES before parsing it', () => {
    const oversized = `{"v":1,"storeSlug":"${STORE}","lines":[],"pad":"${'x'.repeat(CART_COOKIE_MAX_BYTES)}"}`;
    expect(cookieByteLength(oversized)).toBeGreaterThan(CART_COOKIE_MAX_BYTES);
    expect(decodeCartCookie(oversized, STORE)).toEqual({ ok: false, reason: 'too_large' });
  });

  it('reports a wrong schema version', () => {
    expect(decodeCartCookie(cookie({ ...cartOf([]), v: 2 }), STORE)).toEqual({
      ok: false,
      reason: 'stale_version',
    });
    expect(decodeCartCookie(cookie({ storeSlug: STORE, lines: [] }), STORE)).toEqual({
      ok: false,
      reason: 'stale_version',
    });
  });

  it('reports a duplicate product slug (the shared schema refuses it)', () => {
    const duplicate = cookie(
      cartOf([
        { productSlug: 'field-guide', quantity: 1 },
        { productSlug: 'field-guide', quantity: 3 },
      ]),
    );
    expect(decodeCartCookie(duplicate, STORE)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('reports an over-cap quantity and an over-cap line count', () => {
    expect(
      decodeCartCookie(
        cookie(cartOf([{ productSlug: 'field-guide', quantity: MAX_LINE_QUANTITY + 1 }])),
        STORE,
      ),
    ).toEqual({ ok: false, reason: 'invalid' });

    // Short slugs on purpose: 101 lines must still serialise under CART_COOKIE_MAX_BYTES, or the
    // size check would answer first and the line cap would go untested.
    const tooManyLines = cartOf(
      Array.from({ length: MAX_CART_LINES + 1 }, (_unused, index) => ({
        productSlug: `p-${index}`,
        quantity: 1,
      })),
    );
    expect(cookieByteLength(cookie(tooManyLines))).toBeLessThanOrEqual(CART_COOKIE_MAX_BYTES);
    expect(decodeCartCookie(cookie(tooManyLines), STORE)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('reports a zero or fractional quantity and an unknown key', () => {
    expect(
      decodeCartCookie(cookie(cartOf([{ productSlug: 'field-guide', quantity: 0 }])), STORE),
    ).toEqual({ ok: false, reason: 'invalid' });
    expect(
      decodeCartCookie(cookie(cartOf([{ productSlug: 'field-guide', quantity: 1.5 }])), STORE),
    ).toEqual({ ok: false, reason: 'invalid' });
    expect(
      decodeCartCookie(
        cookie({ ...cartOf([]), lines: [{ productSlug: 'field-guide', quantity: 1, price: '1' }] }),
        STORE,
      ),
    ).toEqual({ ok: false, reason: 'invalid' });
  });

  it('refuses a cart whose store does not match the path, and never adopts its lines', () => {
    const other = cookie({
      v: CART_COOKIE_VERSION,
      storeSlug: 'beta-store',
      lines: [{ productSlug: 'field-guide', quantity: 4 }],
    });
    expect(decodeCartCookie(other, STORE)).toEqual({ ok: false, reason: 'other_store' });
    expect(readCartCookie(other, STORE)).toEqual(emptyCart(STORE));
  });

  it('refuses a store slug that could never be a published store', () => {
    expect(decodeCartCookie(cookie({ ...cartOf([]), storeSlug: 'admin' }), 'admin')).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });
});

describe('readCartCookie', () => {
  it('degrades every failure to an empty cart for the store being viewed', () => {
    for (const value of [undefined, '', 'nonsense', cookie({ v: 9 })]) {
      expect(readCartCookie(value, STORE)).toEqual(emptyCart(STORE));
    }
  });

  it('returns the cookie cart when it is valid for this store', () => {
    const cart = cartOf([{ productSlug: 'field-guide', quantity: 2 }]);
    expect(readCartCookie(cookie(cart), STORE)).toEqual(cart);
  });
});

describe('addCartLine', () => {
  it('appends a new line', () => {
    expect(addCartLine(emptyCart(STORE), 'field-guide', 2)).toEqual({
      ok: true,
      cart: cartOf([{ productSlug: 'field-guide', quantity: 2 }]),
    });
  });

  it('MERGES quantities instead of writing a duplicate the schema would reject', () => {
    const cart = cartOf([
      { productSlug: 'field-guide', quantity: 2 },
      { productSlug: 'sample-pack', quantity: 1 },
    ]);
    const merged = addCartLine(cart, 'field-guide', 3);
    expect(merged).toEqual({
      ok: true,
      cart: cartOf([
        { productSlug: 'field-guide', quantity: 5 },
        { productSlug: 'sample-pack', quantity: 1 },
      ]),
    });
    if (!merged.ok) throw new Error('unreachable');
    expect(merged.cart.lines).toHaveLength(2);
    expect(encodeCartCookie(merged.cart).ok).toBe(true);
  });

  it('refuses a merge over MAX_LINE_QUANTITY rather than clamping it', () => {
    const cart = cartOf([{ productSlug: 'field-guide', quantity: MAX_LINE_QUANTITY - 1 }]);
    expect(addCartLine(cart, 'field-guide', 2)).toEqual({ ok: false, reason: 'quantity_limit' });
    expect(addCartLine(cart, 'field-guide', 1)).toEqual({
      ok: true,
      cart: cartOf([{ productSlug: 'field-guide', quantity: MAX_LINE_QUANTITY }]),
    });
  });

  it('refuses a single add over MAX_LINE_QUANTITY', () => {
    expect(addCartLine(emptyCart(STORE), 'field-guide', MAX_LINE_QUANTITY + 1)).toEqual({
      ok: false,
      reason: 'quantity_limit',
    });
  });

  it('refuses a new product once MAX_CART_LINES is reached, but still merges an existing one', () => {
    const full = cartOf(
      Array.from({ length: MAX_CART_LINES }, (_unused, index) => ({
        productSlug: `product-${index}`,
        quantity: 1,
      })),
    );
    expect(addCartLine(full, 'one-more', 1)).toEqual({ ok: false, reason: 'line_limit' });
    expect(addCartLine(full, 'product-0', 1)).toMatchObject({ ok: true });
  });

  it('refuses a slug that is not a product slug and a quantity below 1', () => {
    for (const bad of ['', 'Field Guide', 'ab', '-leading', 'x'.repeat(64)]) {
      expect(addCartLine(emptyCart(STORE), bad, 1)).toEqual({
        ok: false,
        reason: 'invalid_product',
      });
    }
    for (const quantity of [0, -1, 1.5, Number.NaN]) {
      expect(addCartLine(emptyCart(STORE), 'field-guide', quantity)).toEqual({
        ok: false,
        reason: 'invalid_quantity',
      });
    }
  });

  it('does not mutate the cart it was given', () => {
    const cart = cartOf([{ productSlug: 'field-guide', quantity: 1 }]);
    addCartLine(cart, 'field-guide', 1);
    addCartLine(cart, 'sample-pack', 1);
    expect(cart).toEqual(cartOf([{ productSlug: 'field-guide', quantity: 1 }]));
  });
});

describe('setCartLineQuantity', () => {
  it('sets an exact quantity', () => {
    const cart = cartOf([
      { productSlug: 'field-guide', quantity: 2 },
      { productSlug: 'sample-pack', quantity: 1 },
    ]);
    expect(setCartLineQuantity(cart, 'field-guide', 7)).toEqual({
      ok: true,
      cart: cartOf([
        { productSlug: 'field-guide', quantity: 7 },
        { productSlug: 'sample-pack', quantity: 1 },
      ]),
    });
  });

  it('is a no-op for a product that is no longer in the cart', () => {
    const cart = cartOf([{ productSlug: 'field-guide', quantity: 2 }]);
    expect(setCartLineQuantity(cart, 'sample-pack', 3)).toEqual({ ok: true, cart });
  });

  it('refuses 0, a fraction and anything over MAX_LINE_QUANTITY', () => {
    const cart = cartOf([{ productSlug: 'field-guide', quantity: 2 }]);
    expect(setCartLineQuantity(cart, 'field-guide', 0)).toEqual({
      ok: false,
      reason: 'invalid_quantity',
    });
    expect(setCartLineQuantity(cart, 'field-guide', 2.5)).toEqual({
      ok: false,
      reason: 'invalid_quantity',
    });
    expect(setCartLineQuantity(cart, 'field-guide', MAX_LINE_QUANTITY + 1)).toEqual({
      ok: false,
      reason: 'quantity_limit',
    });
  });
});

describe('removeCartLine', () => {
  it('drops the line and leaves the rest alone', () => {
    const cart = cartOf([
      { productSlug: 'field-guide', quantity: 2 },
      { productSlug: 'sample-pack', quantity: 1 },
    ]);
    expect(removeCartLine(cart, 'field-guide')).toEqual(
      cartOf([{ productSlug: 'sample-pack', quantity: 1 }]),
    );
  });

  it('is idempotent, so a double submit is harmless', () => {
    const cart = cartOf([{ productSlug: 'field-guide', quantity: 2 }]);
    const once = removeCartLine(cart, 'field-guide');
    expect(removeCartLine(once, 'field-guide')).toEqual(emptyCart(STORE));
  });
});

describe('cartItemCount / findCartLine', () => {
  it('sums quantities and finds a line', () => {
    const cart = cartOf([
      { productSlug: 'field-guide', quantity: 2 },
      { productSlug: 'sample-pack', quantity: 3 },
    ]);
    expect(cartItemCount(cart)).toBe(5);
    expect(cartItemCount(emptyCart(STORE))).toBe(0);
    expect(findCartLine(cart, 'sample-pack')).toEqual({ productSlug: 'sample-pack', quantity: 3 });
    expect(findCartLine(cart, 'missing')).toBeUndefined();
  });
});

describe('parseQuantityInput', () => {
  it('accepts a whole number within the cap', () => {
    expect(parseQuantityInput('1')).toBe(1);
    expect(parseQuantityInput(' 42 ')).toBe(42);
    expect(parseQuantityInput(String(MAX_LINE_QUANTITY))).toBe(MAX_LINE_QUANTITY);
  });

  it('rejects anything that is not a plain integer in range', () => {
    for (const bad of [
      '',
      '  ',
      '0',
      '-1',
      '1.5',
      '1e3',
      '+1',
      'two',
      '١٢',
      String(MAX_LINE_QUANTITY + 1),
      '9007199254740993',
    ]) {
      expect(parseQuantityInput(bad)).toBeUndefined();
    }
  });
});

describe('cookieByteLength', () => {
  it('counts UTF-8 bytes, not code units', () => {
    expect(cookieByteLength('abc')).toBe(3);
    expect(cookieByteLength('é')).toBe(2);
  });
});
