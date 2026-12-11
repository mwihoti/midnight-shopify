import { AppError } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import { type CartLineInput, computeCartTotal } from './cart.js';

const store = '11111111-1111-4111-8111-111111111111';
const line = (overrides: Partial<CartLineInput> = {}): CartLineInput => ({
  productId: 'p1',
  storeId: store,
  unitPriceMinor: 500n,
  currency: 'USD',
  quantity: 1,
  published: true,
  ...overrides,
});

describe('computeCartTotal', () => {
  it('sums line totals exactly in minor units', () => {
    const total = computeCartTotal(store, 'usd', [
      line({ productId: 'a', unitPriceMinor: 500n, quantity: 2 }),
      line({ productId: 'b', unitPriceMinor: '1999', quantity: 3 }),
      line({ productId: 'c', unitPriceMinor: 1, quantity: 1 }),
    ]);
    expect(total.currency).toBe('USD');
    expect(total.lines.map((l) => l.lineTotalMinor)).toEqual([1000n, 5997n, 1n]);
    expect(total.subtotalMinor).toBe(6998n);
    expect(total.adjustmentsMinor).toBe(0n);
    expect(total.totalMinor).toBe(6998n);
    expect(total.itemCount).toBe(6);
  });

  it('never loses precision on amounts that would break floats', () => {
    // 0.1 + 0.2 style failure is impossible with integers: 10 + 20 = 30.
    const total = computeCartTotal(store, 'USD', [
      line({ productId: 'a', unitPriceMinor: 10n }),
      line({ productId: 'b', unitPriceMinor: 20n }),
    ]);
    expect(total.totalMinor).toBe(30n);
    // Large values beyond 2^53 remain exact.
    const big = computeCartTotal(store, 'USD', [
      line({ unitPriceMinor: 9_007_199_254_740_993n, quantity: 3 }),
    ]);
    expect(big.totalMinor).toBe(27_021_597_764_222_979n);
  });

  it('rejects empty carts', () => {
    expect(() => computeCartTotal(store, 'USD', [])).toThrow(AppError);
    try {
      computeCartTotal(store, 'USD', []);
    } catch (error) {
      expect((error as AppError).code).toBe('VALIDATION_FAILED');
    }
  });

  it('rejects cross-store lines as tenant scope violations', () => {
    try {
      computeCartTotal(store, 'USD', [line(), line({ productId: 'p2', storeId: 'other-store' })]);
      expect.unreachable();
    } catch (error) {
      expect((error as AppError).code).toBe('TENANT_SCOPE_VIOLATION');
    }
  });

  it('rejects unpublished products and currency mismatches', () => {
    expect(() => computeCartTotal(store, 'USD', [line({ published: false })])).toThrow(
      /not published/,
    );
    expect(() => computeCartTotal(store, 'USD', [line({ currency: 'EUR' })])).toThrow(/currency/);
  });

  it('rejects bad quantities, float prices and duplicate lines', () => {
    expect(() => computeCartTotal(store, 'USD', [line({ quantity: 0 })])).toThrow(/quantity/);
    expect(() => computeCartTotal(store, 'USD', [line({ quantity: 1.5 })])).toThrow(/quantity/);
    expect(() => computeCartTotal(store, 'USD', [line({ quantity: 10_001 })])).toThrow(/quantity/);
    expect(() => computeCartTotal(store, 'USD', [line({ unitPriceMinor: 5.5 })])).toThrow(
      /invalid unit price/,
    );
    expect(() => computeCartTotal(store, 'USD', [line({ unitPriceMinor: '5.00' })])).toThrow(
      /invalid unit price/,
    );
    expect(() => computeCartTotal(store, 'USD', [line(), line()])).toThrow(/duplicate/);
  });

  it('accepts zero-priced (free) items', () => {
    const total = computeCartTotal(store, 'USD', [line({ unitPriceMinor: 0n, quantity: 5 })]);
    expect(total.totalMinor).toBe(0n);
    expect(total.itemCount).toBe(5);
  });
});
