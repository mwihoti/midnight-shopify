import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { quantitySchema } from '../schemas.js';
import {
  CART_COOKIE_MAX_BYTES,
  CART_COOKIE_NAME,
  CART_COOKIE_VERSION,
  MAX_CART_LINES,
  MAX_LINE_QUANTITY,
  cartCookieSchema,
  cartLineSchema,
  cartQuoteBodySchema,
  type CartQuoteDto,
  type CartQuoteLineDto,
} from './cart.js';

/**
 * `packages/commerce` depends on `packages/shared`, so the cart bounds cannot be imported from
 * `computeCartTotal`'s module without a dependency cycle. Read the literals out of its source
 * instead: if anyone changes a bound on either side, these assertions fail rather than letting the
 * request schema and the arithmetic disagree (M2 design §7.4).
 */
const COMMERCE_CART_MODULE = resolve(import.meta.dirname, '../../../commerce/src/cart.ts');

function commerceBound(name: string): number {
  const source = readFileSync(COMMERCE_CART_MODULE, 'utf8');
  const match = new RegExp(`^export const ${name} = ([0-9_]+);$`, 'm').exec(source);
  if (!match?.[1]) {
    throw new Error(
      `${name} is no longer declared as a numeric literal in ${COMMERCE_CART_MODULE}`,
    );
  }
  return Number(match[1].replaceAll('_', ''));
}

const ID_LIKE = /id$|^id|objectkey|contenthash|hash$/i;

describe('cart bounds', () => {
  it('match the bounds computeCartTotal enforces in @veilcommerce/commerce', () => {
    expect(MAX_CART_LINES).toBe(commerceBound('MAX_CART_LINES'));
    expect(MAX_LINE_QUANTITY).toBe(commerceBound('MAX_LINE_QUANTITY'));
    expect(MAX_CART_LINES).toBe(100);
    expect(MAX_LINE_QUANTITY).toBe(10_000);
  });

  it('match the shared quantitySchema bound, which cart lines reuse', () => {
    expect(quantitySchema.safeParse(MAX_LINE_QUANTITY).success).toBe(true);
    expect(quantitySchema.safeParse(MAX_LINE_QUANTITY + 1).success).toBe(false);
  });
});

describe('cartLineSchema', () => {
  it('normalises the product slug and accepts quantities 1..MAX_LINE_QUANTITY', () => {
    expect(cartLineSchema.parse({ productSlug: ' Weekly-Planner ', quantity: 1 })).toEqual({
      productSlug: 'weekly-planner',
      quantity: 1,
    });
    expect(
      cartLineSchema.safeParse({ productSlug: 'planner', quantity: MAX_LINE_QUANTITY }).success,
    ).toBe(true);
  });

  it('rejects quantities outside the bound and non-integers', () => {
    for (const bad of [0, -1, 1.5, MAX_LINE_QUANTITY + 1, '1', null, Number.NaN]) {
      expect(
        cartLineSchema.safeParse({ productSlug: 'planner', quantity: bad }).success,
        String(bad),
      ).toBe(false);
    }
  });

  it('is strict: unknown keys are rejected, not stripped', () => {
    const result = cartLineSchema.safeParse({
      productSlug: 'planner',
      quantity: 1,
      unitPriceMinor: '1',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.code).toBe('unrecognized_keys');
    }
    // A client-supplied price must never survive validation.
    expect(
      cartLineSchema.safeParse({ productSlug: 'planner', quantity: 1, productId: 'x' }).success,
    ).toBe(false);
  });
});

describe('cartCookieSchema', () => {
  it('names the cookie vc_cart, version 1, capped at 4 KB', () => {
    expect(CART_COOKIE_NAME).toBe('vc_cart');
    expect(CART_COOKIE_VERSION).toBe(1);
    expect(CART_COOKIE_MAX_BYTES).toBe(4096);
  });

  it('parses a cart and normalises slugs', () => {
    expect(
      cartCookieSchema.parse({
        v: 1,
        storeSlug: ' Demo-Prints ',
        lines: [{ productSlug: 'Weekly-Planner', quantity: 2 }],
      }),
    ).toEqual({
      v: 1,
      storeSlug: 'demo-prints',
      lines: [{ productSlug: 'weekly-planner', quantity: 2 }],
    });
  });

  it('accepts an empty cart (the last line was removed)', () => {
    expect(cartCookieSchema.parse({ v: 1, storeSlug: 'demo-prints', lines: [] })).toEqual({
      v: 1,
      storeSlug: 'demo-prints',
      lines: [],
    });
  });

  it('rejects any version other than 1', () => {
    for (const bad of [0, 2, '1', null, undefined]) {
      expect(
        cartCookieSchema.safeParse({ v: bad, storeSlug: 'demo-prints', lines: [] }).success,
        String(bad),
      ).toBe(false);
    }
  });

  it('applies store slug rules to storeSlug, so reserved words are refused', () => {
    for (const bad of ['cart', 'checkout', 'api', 'ab', 'a_b', '']) {
      expect(cartCookieSchema.safeParse({ v: 1, storeSlug: bad, lines: [] }).success, bad).toBe(
        false,
      );
    }
  });

  it('rejects duplicate product lines, because computeCartTotal refuses them', () => {
    const result = cartCookieSchema.safeParse({
      v: 1,
      storeSlug: 'demo-prints',
      lines: [
        { productSlug: 'planner', quantity: 1 },
        { productSlug: 'planner', quantity: 2 },
      ],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(
        'duplicate product line; merge quantities instead',
      );
    }
    // Slug normalisation happens first, so differing case is still a duplicate.
    expect(
      cartCookieSchema.safeParse({
        v: 1,
        storeSlug: 'demo-prints',
        lines: [
          { productSlug: 'Planner', quantity: 1 },
          { productSlug: 'planner', quantity: 1 },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects more than MAX_CART_LINES lines', () => {
    const lines = (count: number) =>
      Array.from({ length: count }, (_value, index) => ({
        productSlug: `product-${index}`,
        quantity: 1,
      }));
    expect(
      cartCookieSchema.safeParse({ v: 1, storeSlug: 'demo-prints', lines: lines(MAX_CART_LINES) })
        .success,
    ).toBe(true);
    expect(
      cartCookieSchema.safeParse({
        v: 1,
        storeSlug: 'demo-prints',
        lines: lines(MAX_CART_LINES + 1),
      }).success,
    ).toBe(false);
  });

  it('is strict: a cookie with unknown keys is rejected, not stripped', () => {
    const result = cartCookieSchema.safeParse({
      v: 1,
      storeSlug: 'demo-prints',
      lines: [],
      totalMinor: '1',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.code).toBe('unrecognized_keys');
    }
  });
});

describe('cartQuoteBodySchema', () => {
  it('accepts a store slug and at least one line', () => {
    expect(
      cartQuoteBodySchema.parse({
        storeSlug: 'demo-prints',
        lines: [{ productSlug: 'weekly-planner', quantity: 3 }],
      }),
    ).toEqual({
      storeSlug: 'demo-prints',
      lines: [{ productSlug: 'weekly-planner', quantity: 3 }],
    });
  });

  it('rejects an empty cart, because computeCartTotal rejects one', () => {
    const result = cartQuoteBodySchema.safeParse({ storeSlug: 'demo-prints', lines: [] });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe('cart is empty');
    }
  });

  it('rejects a missing storeSlug, duplicate lines and over-long carts', () => {
    expect(
      cartQuoteBodySchema.safeParse({ lines: [{ productSlug: 'planner', quantity: 1 }] }).success,
    ).toBe(false);
    expect(
      cartQuoteBodySchema.safeParse({
        storeSlug: 'demo-prints',
        lines: [
          { productSlug: 'planner', quantity: 1 },
          { productSlug: 'planner', quantity: 1 },
        ],
      }).success,
    ).toBe(false);
    expect(
      cartQuoteBodySchema.safeParse({
        storeSlug: 'demo-prints',
        lines: Array.from({ length: MAX_CART_LINES + 1 }, (_value, index) => ({
          productSlug: `product-${index}`,
          quantity: 1,
        })),
      }).success,
    ).toBe(false);
  });

  it('never accepts a client-supplied price or total', () => {
    expect(
      cartQuoteBodySchema.safeParse({
        storeSlug: 'demo-prints',
        lines: [{ productSlug: 'planner', quantity: 1, unitPriceMinor: '1' }],
      }).success,
    ).toBe(false);
    // Unknown keys on the body itself are stripped, so a sent total is simply not read.
    expect(
      cartQuoteBodySchema.parse({
        storeSlug: 'demo-prints',
        lines: [{ productSlug: 'planner', quantity: 1 }],
        totalMinor: '0',
      }),
    ).toEqual({ storeSlug: 'demo-prints', lines: [{ productSlug: 'planner', quantity: 1 }] });
  });
});

// ---------------------------------------------------------------------------
// DTO key sets, frozen the same way as in products.test.ts: `satisfies Record<keyof Dto, true>`
// catches a field added to or removed from the interface, the runtime assertion freezes the set.
// ---------------------------------------------------------------------------

const CART_QUOTE_LINE_DTO_KEYS = {
  productSlug: true,
  title: true,
  quantity: true,
  unitPriceMinor: true,
  lineTotalMinor: true,
} as const satisfies Record<keyof CartQuoteLineDto, true>;

const CART_QUOTE_DTO_KEYS = {
  storeSlug: true,
  currency: true,
  lines: true,
  subtotalMinor: true,
  adjustmentsMinor: true,
  totalMinor: true,
  itemCount: true,
} as const satisfies Record<keyof CartQuoteDto, true>;

describe('cart DTO shapes', () => {
  it('CartQuoteLineDto is exactly productSlug, title, quantity, unitPriceMinor, lineTotalMinor', () => {
    expect(Object.keys(CART_QUOTE_LINE_DTO_KEYS)).toEqual([
      'productSlug',
      'title',
      'quantity',
      'unitPriceMinor',
      'lineTotalMinor',
    ]);
  });

  it('CartQuoteDto carries server-computed totals only', () => {
    expect(Object.keys(CART_QUOTE_DTO_KEYS)).toEqual([
      'storeSlug',
      'currency',
      'lines',
      'subtotalMinor',
      'adjustmentsMinor',
      'totalMinor',
      'itemCount',
    ]);
  });

  it('neither cart DTO carries an id, an object key or a content hash', () => {
    const keys = [...Object.keys(CART_QUOTE_LINE_DTO_KEYS), ...Object.keys(CART_QUOTE_DTO_KEYS)];
    for (const key of keys) {
      expect(ID_LIKE.test(key), key).toBe(false);
    }
    for (const forbidden of ['id', 'productId', 'storeId', 'objectKey', 'contentHash']) {
      expect(keys, forbidden).not.toContain(forbidden);
    }
  });
});
