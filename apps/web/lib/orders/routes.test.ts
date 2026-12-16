import { describe, expect, it } from 'vitest';

import {
  ORDER_CURSOR_MAX_LENGTH,
  merchantOrdersPath,
  parseOrderIdParam,
  parseOrderListFlags,
} from './routes';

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
