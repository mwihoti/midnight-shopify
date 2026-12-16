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
