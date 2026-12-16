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
  });

  it('takes the first value when the flag is repeated', () => {
    expect(parseCheckoutFlags({ error: ['conflict', 'failed'] })).toEqual({ error: 'conflict' });
  });
});

describe('CHECKOUT_ERROR_MESSAGES', () => {
  it('has a readable sentence for every code', () => {
    const codes: readonly CheckoutErrorCode[] = [
      'invalid',
      'not_found',
      'unpriceable',
      'conflict',
      'rate_limited',
      'not_implemented',
      'unavailable',
      'payment_unavailable',
      'failed',
    ];
    for (const code of codes) {
      expect(CHECKOUT_ERROR_MESSAGES[code]).toMatch(/\.$/);
    }
    expect(Object.keys(CHECKOUT_ERROR_MESSAGES)).toHaveLength(codes.length);
  });
});

describe('checkoutErrorForStatus', () => {
  it('maps every status the checkout route can answer', () => {
    expect(checkoutErrorForStatus(400)).toBe('invalid');
    expect(checkoutErrorForStatus(404)).toBe('not_found');
    expect(checkoutErrorForStatus(422)).toBe('unpriceable');
    expect(checkoutErrorForStatus(409)).toBe('conflict');
    expect(checkoutErrorForStatus(429)).toBe('rate_limited');
    expect(checkoutErrorForStatus(501)).toBe('not_implemented');
    expect(checkoutErrorForStatus(503)).toBe('unavailable');
  });

  it('falls back to failed for anything else', () => {
    expect(checkoutErrorForStatus(500)).toBe('failed');
    expect(checkoutErrorForStatus(403)).toBe('failed');
  });

  it('distinguishes a 422 unresolved payment recipient from a 422 unpriceable cart', () => {
    expect(checkoutErrorForStatus(422, 'PAYMENT_RECIPIENT_UNRESOLVED')).toBe('payment_unavailable');
    expect(checkoutErrorForStatus(422, 'UNPROCESSABLE')).toBe('unpriceable');
    expect(checkoutErrorForStatus(422)).toBe('unpriceable');
  });
});
