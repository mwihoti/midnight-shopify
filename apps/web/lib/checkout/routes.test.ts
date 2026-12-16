import { describe, expect, it } from 'vitest';

import {
  CHECKOUT_ERROR_MESSAGES,
  type CheckoutErrorCode,
  checkoutErrorForStatus,
  checkoutPath,
  orderStatusPath,
  parseCheckoutFlags,
} from './routes';

describe('checkoutPath', () => {
  it('is the storefront path plus /checkout', () => {
    expect(checkoutPath('alpha-store')).toBe('/s/alpha-store/checkout');
  });

  it('carries the one-shot error flag', () => {
    expect(checkoutPath('alpha-store', { error: 'unavailable' })).toBe(
      '/s/alpha-store/checkout?error=unavailable',
    );
  });

  it('encodes the slug (it is a URL segment, never interpolated raw)', () => {
    expect(checkoutPath('a b/c')).toBe('/s/a%20b%2Fc/checkout');
  });
});

describe('orderStatusPath', () => {
  it('is the storefront path plus /orders/<orderId>', () => {
    expect(orderStatusPath('alpha-store', 'order-1')).toBe('/s/alpha-store/orders/order-1');
  });

  it('encodes both segments', () => {
    expect(orderStatusPath('a b', 'c/d')).toBe('/s/a%20b/orders/c%2Fd');
  });
});

describe('parseCheckoutFlags', () => {
  it('reads a known error code', () => {
    expect(parseCheckoutFlags({ error: 'conflict' })).toEqual({ error: 'conflict' });
  });

  it('defaults to nothing shown', () => {
    expect(parseCheckoutFlags({})).toEqual({ error: undefined });
  });

  it('ignores an unknown or tampered error code', () => {
    for (const error of ['', 'boom', '<script>', 'INVALID']) {
      expect(parseCheckoutFlags({ error }).error).toBeUndefined();
    }
