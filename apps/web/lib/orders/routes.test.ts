import { describe, expect, it } from 'vitest';

import {
  ORDER_CURSOR_MAX_LENGTH,
  merchantOrdersPath,
  orderDetailErrorForStatus,
  orderDetailPath,
  parseOrderDetailFlags,
  parseOrderIdParam,
  parseOrderListFlags,
  parseSettledAmountInput,
} from './routes';

const STORE_ID = '0b5f8a1e-6b1d-4a3a-9f3a-0d2b6c7e8f90';
const VALID_ORDER_ID = '11111111-1111-4111-8111-111111111111';

describe('merchantOrdersPath', () => {
  it('is the dashboard store path plus /orders', () => {
    expect(merchantOrdersPath('store-1')).toBe('/dashboard/store-1/orders');
  });

  it('carries the pagination cursor', () => {
    expect(merchantOrdersPath('store-1', { cursor: 'abc' })).toBe(
      '/dashboard/store-1/orders?cursor=abc',
    );
  });

  it('drops an empty cursor', () => {
    expect(merchantOrdersPath('store-1', { cursor: '' })).toBe('/dashboard/store-1/orders');
  });

  it('encodes the store id (it is a URL segment, never interpolated raw)', () => {
    expect(merchantOrdersPath('a b/c')).toBe('/dashboard/a%20b%2Fc/orders');
  });
});

describe('parseOrderListFlags', () => {
  it('reads the cursor', () => {
    expect(parseOrderListFlags({ cursor: 'abc' })).toEqual({ cursor: 'abc' });
  });

  it('defaults to no cursor', () => {
    expect(parseOrderListFlags({})).toEqual({ cursor: undefined });
  });

  it('drops an overlong cursor', () => {
    const cursor = 'x'.repeat(ORDER_CURSOR_MAX_LENGTH + 1);
    expect(parseOrderListFlags({ cursor }).cursor).toBeUndefined();
  });

  it('trims whitespace and drops an empty result', () => {
    expect(parseOrderListFlags({ cursor: '   ' }).cursor).toBeUndefined();
  });

  it('takes the first value when the flag is repeated', () => {
    expect(parseOrderListFlags({ cursor: ['a', 'b'] })).toEqual({ cursor: 'a' });
  });
});

describe('parseOrderIdParam', () => {
  it('accepts a valid uuid', () => {
    expect(parseOrderIdParam(VALID_ORDER_ID)).toBe(VALID_ORDER_ID);
  });

  it('rejects anything that is not a uuid', () => {
    for (const value of [undefined, '', 'not-a-uuid', '11111111-1111-1111-1111-111111111111x']) {
      expect(parseOrderIdParam(value)).toBeUndefined();
    }
  });
});

describe('orderDetailPath', () => {
  it('has no query string when no flag is set', () => {
    expect(orderDetailPath(STORE_ID, VALID_ORDER_ID)).toBe(
      `/dashboard/${STORE_ID}/orders/${VALID_ORDER_ID}`,
    );
  });

  it('carries the one-shot flags a redirect uses', () => {
    expect(orderDetailPath(STORE_ID, VALID_ORDER_ID, { saved: true })).toBe(
      `/dashboard/${STORE_ID}/orders/${VALID_ORDER_ID}?saved=1`,
    );
    expect(orderDetailPath(STORE_ID, VALID_ORDER_ID, { error: 'conflict' })).toBe(
      `/dashboard/${STORE_ID}/orders/${VALID_ORDER_ID}?error=conflict`,
    );
  });

  it('percent-encodes both ids', () => {
    expect(orderDetailPath('a b', 'c/d')).toBe('/dashboard/a%20b/orders/c%2Fd');
  });
});

describe('parseOrderDetailFlags', () => {
  it('reads the banners and ignores an unknown error code', () => {
    expect(parseOrderDetailFlags({ saved: '1', error: 'nonsense' })).toEqual({
      saved: true,
      error: undefined,
    });
  });

  it('defaults to no flags', () => {
    expect(parseOrderDetailFlags({})).toEqual({ saved: false, error: undefined });
  });

  it('accepts every known error code', () => {
    for (const error of ['forbidden', 'not_found', 'conflict', 'invalid_amount', 'failed']) {
      expect(parseOrderDetailFlags({ error }).error).toBe(error);
    }
  });
});

describe('orderDetailErrorForStatus', () => {
  it('maps the statuses the exception/refund routes can answer', () => {
    expect(orderDetailErrorForStatus(403)).toBe('forbidden');
    expect(orderDetailErrorForStatus(404)).toBe('not_found');
    expect(orderDetailErrorForStatus(409)).toBe('conflict');
    expect(orderDetailErrorForStatus(500)).toBe('failed');
  });
});

describe('parseSettledAmountInput', () => {
  it('accepts digits only, trimmed', () => {
    expect(parseSettledAmountInput('  1234  ')).toBe('1234');
    expect(parseSettledAmountInput('0')).toBe('0');
  });

  it('rejects anything that is not a plain non-negative integer', () => {
    for (const value of ['', '  ', '12.34', '-5', '1e10', '12 34', 'abc']) {
      expect(parseSettledAmountInput(value)).toBeUndefined();
    }
  });

  it('rejects an overlong value (over the API field max of 64 digits)', () => {
    expect(parseSettledAmountInput('1'.repeat(65))).toBeUndefined();
    expect(parseSettledAmountInput('1'.repeat(64))).toBe('1'.repeat(64));
  });
});
