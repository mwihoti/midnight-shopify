import { describe, expect, it } from 'vitest';

import {
  ASSET_OBJECT_KEY_PATTERN,
  SAFE_FILE_NAME_FALLBACK,
  SAFE_FILE_NAME_MAX_LENGTH,
  assertSafeObjectKey,
  buildAssetObjectKey,
  isAssetObjectKey,
  isSafeObjectKey,
  sanitizeFileName,
} from './keys.js';
import { isStorageError } from './port.js';

const STORE_ID = '11111111-1111-4111-8111-111111111111';
const PRODUCT_ID = '22222222-2222-4222-8222-222222222222';
const ASSET_ID = '33333333-3333-4333-8333-333333333333';

describe('sanitizeFileName', () => {
  it('keeps an already safe name', () => {
    expect(sanitizeFileName('weekly-planner_v2.pdf')).toBe('weekly-planner_v2.pdf');
  });

  it('reduces to [A-Za-z0-9._-] and collapses runs', () => {
    expect(sanitizeFileName('My Weekly   Planner (2026).pdf')).toBe('My-Weekly-Planner-2026-.pdf');
    expect(sanitizeFileName('a///b')).toBe('a-b');
  });

  it('strips directory components so a key can never gain a segment', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('etc-passwd');
    expect(sanitizeFileName('C:\\Users\\me\\file.pdf')).toBe('C-Users-me-file.pdf');
  });

  it('falls back to "asset" for a name with nothing safe left', () => {
    for (const bad of ['', '   ', '...', '..', '.', '///', '???', '\u0000']) {
      expect(sanitizeFileName(bad), bad).toBe(SAFE_FILE_NAME_FALLBACK);
    }
  });

  it('never produces a hidden file or a dot segment', () => {
    expect(sanitizeFileName('.env')).toBe('env');
    expect(sanitizeFileName('.hidden.pdf')).toBe('hidden.pdf');
  });

  it('trims to 128 characters without leaving a trailing separator', () => {
    const long = `${'a'.repeat(200)}.pdf`;
    const safe = sanitizeFileName(long);
    expect(safe).toHaveLength(SAFE_FILE_NAME_MAX_LENGTH);
    expect(safe.endsWith('-')).toBe(false);
    expect(sanitizeFileName(`${'a'.repeat(127)}-bbb`)).toHaveLength(127);
  });
});

describe('buildAssetObjectKey', () => {
  it('builds the design §3.1 key', () => {
    expect(
      buildAssetObjectKey({
        storeId: STORE_ID,
        productId: PRODUCT_ID,
        assetId: ASSET_ID,
        version: 3,
        fileName: 'Weekly Planner.pdf',
      }),
    ).toBe(`stores/${STORE_ID}/products/${PRODUCT_ID}/assets/${ASSET_ID}/v3/Weekly-Planner.pdf`);
  });

  it('lower-cases the identifiers and matches the key pattern', () => {
    const key = buildAssetObjectKey({
      storeId: STORE_ID.toUpperCase(),
      productId: PRODUCT_ID.toUpperCase(),
      assetId: ASSET_ID.toUpperCase(),
      version: 1,
      fileName: 'x.pdf',
    });
    expect(key).toContain(STORE_ID);
    expect(ASSET_OBJECT_KEY_PATTERN.test(key)).toBe(true);
    expect(isAssetObjectKey(key)).toBe(true);
    expect(isSafeObjectKey(key)).toBe(true);
  });

  it('is collision-free across tenants for the same product and filename', () => {
    const a = buildAssetObjectKey({
      storeId: STORE_ID,
      productId: PRODUCT_ID,
      assetId: ASSET_ID,
      version: 1,
      fileName: 'same.pdf',
    });
    const b = buildAssetObjectKey({
      storeId: PRODUCT_ID,
      productId: PRODUCT_ID,
      assetId: ASSET_ID,
      version: 1,
      fileName: 'same.pdf',
    });
    expect(a).not.toBe(b);
  });

  it('refuses a non-UUID component, naming the field', () => {
    for (const field of ['storeId', 'productId', 'assetId'] as const) {
      const parts = {
        storeId: STORE_ID,
        productId: PRODUCT_ID,
        assetId: ASSET_ID,
        version: 1,
        fileName: 'x.pdf',
        [field]: 'not-a-uuid',
      };
      expect(() => buildAssetObjectKey(parts), field).toThrowError(
        new RegExp(`${field} must be a UUID`),
      );
    }
  });

  it('refuses a non-positive or fractional version', () => {
    for (const version of [0, -1, 1.5, Number.NaN]) {
      expect(
        () =>
          buildAssetObjectKey({
            storeId: STORE_ID,
            productId: PRODUCT_ID,
            assetId: ASSET_ID,
            version,
            fileName: 'x.pdf',
          }),
        String(version),
      ).toThrowError(/version must be a positive integer/);
    }
  });
});

describe('isAssetObjectKey', () => {
  it('rejects anything that is not the full key shape', () => {
    const valid = `stores/${STORE_ID}/products/${PRODUCT_ID}/assets/${ASSET_ID}/v1/x.pdf`;
    expect(isAssetObjectKey(valid)).toBe(true);
    for (const bad of [
      `${valid}/extra`,
      `prefix/${valid}`,
      valid.replace('/v1/', '/v0/'),
      valid.replace('/v1/', '/1/'),
      valid.replace('stores/', 'store/'),
      valid.replace(STORE_ID, 'nope'),
      `${valid}\n`,
    ]) {
      expect(isAssetObjectKey(bad), bad).toBe(false);
    }
  });
});

describe('isSafeObjectKey', () => {
  it('accepts plain keys such as the seed data', () => {
    expect(isSafeObjectKey('seed/demo-prints/printable-weekly-planner/v1.pdf')).toBe(true);
  });

  it('rejects traversal, absolute, empty and odd keys', () => {
    for (const bad of [
      '',
      '/leading',
      'trailing/',
      'a//b',
      '../secret',
      'a/../../b',
      'a/./b',
      '.',
      '..',
      'a b',
      'a\\b',
      'a\u0000b',
      'héllo',
      'a'.repeat(1025),
    ]) {
      expect(isSafeObjectKey(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('assertSafeObjectKey throws a storage error that does not contain the key', () => {
    try {
      assertSafeObjectKey('../secret');
      expect.unreachable('expected a storage error');
    } catch (error) {
      expect(isStorageError(error, 'invalid_key')).toBe(true);
      expect((error as Error).message).not.toContain('secret');
    }
  });
});
