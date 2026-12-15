import { MAX_CART_LINES, MAX_LINE_QUANTITY } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import { CART_ERROR_MESSAGES, type CartErrorCode, cartPath, parseCartFlags } from './routes';

describe('cartPath', () => {
  it('is the storefront path plus /cart', () => {
    expect(cartPath('alpha-store')).toBe('/s/alpha-store/cart');
  });

  it('carries the one-shot outcome flags', () => {
    expect(cartPath('alpha-store', { added: true })).toBe('/s/alpha-store/cart?added=1');
    expect(cartPath('alpha-store', { updated: true })).toBe('/s/alpha-store/cart?updated=1');
    expect(cartPath('alpha-store', { removed: true })).toBe('/s/alpha-store/cart?removed=1');
    expect(cartPath('alpha-store', { error: 'line_limit' })).toBe(
      '/s/alpha-store/cart?error=line_limit',
    );
    expect(cartPath('alpha-store', { added: true, error: 'quantity_limit' })).toBe(
      '/s/alpha-store/cart?added=1&error=quantity_limit',
    );
  });

  it('encodes the slug (it is a URL segment, never interpolated raw)', () => {
    expect(cartPath('a b/c')).toBe('/s/a%20b%2Fc/cart');
  });
});

describe('parseCartFlags', () => {
  it('reads every flag', () => {
    expect(parseCartFlags({ added: '1', updated: '1', removed: '1', error: 'too_large' })).toEqual({
      added: true,
      updated: true,
      removed: true,
      error: 'too_large',
    });
  });

  it('defaults to nothing shown', () => {
    expect(parseCartFlags({})).toEqual({
      added: false,
      updated: false,
      removed: false,
      error: undefined,
    });
  });

  it('ignores an unknown or tampered error code', () => {
    for (const error of ['', 'boom', '<script>', 'LINE_LIMIT']) {
      expect(parseCartFlags({ error }).error).toBeUndefined();
    }
  });

  it('ignores a flag whose value is not exactly "1"', () => {
    expect(parseCartFlags({ added: 'true', removed: '0' })).toMatchObject({
      added: false,
      removed: false,
    });
  });

  it('takes the first value when a flag is repeated', () => {
    expect(parseCartFlags({ added: ['1', '0'], error: ['line_limit', 'too_large'] })).toMatchObject(
      {
        added: true,
        error: 'line_limit',
      },
    );
  });
});

describe('CART_ERROR_MESSAGES', () => {
  it('has a readable sentence for every code', () => {
    const codes: readonly CartErrorCode[] = [
      'invalid_product',
      'invalid_quantity',
      'line_limit',
      'quantity_limit',
      'too_large',
      'unavailable',
    ];
    for (const code of codes) {
      expect(CART_ERROR_MESSAGES[code]).toMatch(/\.$/);
    }
    expect(Object.keys(CART_ERROR_MESSAGES)).toHaveLength(codes.length);
  });

  it('quotes the shared caps rather than its own numbers', () => {
    expect(CART_ERROR_MESSAGES.line_limit).toContain(String(MAX_CART_LINES));
    expect(CART_ERROR_MESSAGES.quantity_limit).toContain(MAX_LINE_QUANTITY.toLocaleString('en-GB'));
  });
});
