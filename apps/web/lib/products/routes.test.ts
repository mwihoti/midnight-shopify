import { describe, expect, it } from 'vitest';

import {
  PRODUCT_CURSOR_MAX_LENGTH,
  PRODUCT_ERROR_MESSAGES,
  newProductPath,
  parseAssetIdParam,
  parseProductFlags,
  parseProductIdParam,
  productEditPath,
  productErrorForStatus,
  productsPath,
} from './routes';

const STORE_ID = '0b5f8a1e-6b1d-4a3a-9f3a-0d2b6c7e8f90';
const PRODUCT_ID = '7c6f4e2a-1234-4b56-8def-0a1b2c3d4e5f';

describe('productsPath', () => {
  it('has no query string when no flag is set', () => {
    expect(productsPath(STORE_ID)).toBe(`/dashboard/${STORE_ID}/products`);
  });

  it('carries the one-shot flags a redirect uses', () => {
    expect(productsPath(STORE_ID, { created: true })).toBe(
      `/dashboard/${STORE_ID}/products?created=1`,
    );
    expect(productsPath(STORE_ID, { saved: true, error: 'needs_asset' })).toBe(
      `/dashboard/${STORE_ID}/products?saved=1&error=needs_asset`,
    );
  });

  it('percent-encodes the store id so a tampered segment cannot escape the path', () => {
    expect(productsPath('../../etc')).toBe('/dashboard/..%2F..%2Fetc/products');
  });

  it('omits an empty cursor rather than asking for an empty page', () => {
    expect(productsPath(STORE_ID, { cursor: '' })).toBe(`/dashboard/${STORE_ID}/products`);
    expect(productsPath(STORE_ID, { cursor: 'abc' })).toBe(
      `/dashboard/${STORE_ID}/products?cursor=abc`,
    );
  });
});

describe('newProductPath / productEditPath', () => {
  it('builds the merchant paths', () => {
    expect(newProductPath(STORE_ID)).toBe(`/dashboard/${STORE_ID}/products/new`);
    expect(productEditPath(STORE_ID, PRODUCT_ID)).toBe(
      `/dashboard/${STORE_ID}/products/${PRODUCT_ID}`,
    );
    expect(productEditPath(STORE_ID, PRODUCT_ID, { saved: true })).toBe(
      `/dashboard/${STORE_ID}/products/${PRODUCT_ID}?saved=1`,
    );
  });
});

describe('parseProductFlags', () => {
  it('reads the banners and ignores an unknown error code', () => {
    expect(parseProductFlags({ created: '1', error: 'nonsense' })).toEqual({
      created: true,
      saved: false,
      error: undefined,
      cursor: undefined,
    });
  });

  it('accepts every known error code', () => {
    for (const code of Object.keys(PRODUCT_ERROR_MESSAGES)) {
      expect(parseProductFlags({ error: code }).error).toBe(code);
    }
  });

  it('takes the first value of a repeated parameter', () => {
    expect(parseProductFlags({ saved: ['1', '0'] }).saved).toBe(true);
    expect(parseProductFlags({ error: ['conflict', 'failed'] }).error).toBe('conflict');
  });

  it('treats a non-"1" flag as absent', () => {
    expect(parseProductFlags({ created: 'yes', saved: '' })).toEqual({
      created: false,
      saved: false,
      error: undefined,
      cursor: undefined,
    });
  });

  it('drops a cursor that is empty or longer than the API accepts', () => {
    expect(parseProductFlags({ cursor: '   ' }).cursor).toBeUndefined();
    expect(
      parseProductFlags({ cursor: 'x'.repeat(PRODUCT_CURSOR_MAX_LENGTH + 1) }).cursor,
    ).toBeUndefined();
    expect(parseProductFlags({ cursor: ' abc ' }).cursor).toBe('abc');
  });
});

describe('productErrorForStatus', () => {
  it('maps the statuses the product routes answer', () => {
    expect(productErrorForStatus(403)).toBe('forbidden');
    expect(productErrorForStatus(404)).toBe('not_found');
    expect(productErrorForStatus(409)).toBe('conflict');
    // 422 is the publish precondition: "needs at least one verified file".
    expect(productErrorForStatus(422)).toBe('needs_asset');
    expect(productErrorForStatus(503)).toBe('storage');
    expect(productErrorForStatus(500)).toBe('failed');
    expect(productErrorForStatus(418)).toBe('failed');
  });

  it('has a message for every code it can return', () => {
    for (const status of [403, 404, 409, 422, 503, 500]) {
      expect(PRODUCT_ERROR_MESSAGES[productErrorForStatus(status)]).toBeTruthy();
    }
  });
});

describe('parseProductIdParam', () => {
  it('accepts a UUID and lowercases it', () => {
    expect(parseProductIdParam(PRODUCT_ID.toUpperCase())).toBe(PRODUCT_ID);
    expect(parseAssetIdParam(PRODUCT_ID)).toBe(PRODUCT_ID);
  });

  it('refuses anything that is not a UUID', () => {
    expect(parseProductIdParam(undefined)).toBeUndefined();
    expect(parseProductIdParam('')).toBeUndefined();
    expect(parseProductIdParam('not-a-uuid')).toBeUndefined();
    expect(parseProductIdParam(`${PRODUCT_ID} `)).toBeUndefined();
  });
});
