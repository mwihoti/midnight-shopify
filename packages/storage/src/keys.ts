/**
 * Object key layout and filename sanitiser (M2 design §3.1, ADR-0012 decision 8).
 *
 * ```
 * stores/{storeId}/products/{productId}/assets/{assetId}/v{version}/{safeFileName}
 * ```
 *
 * Every component is server-derived: `storeId` and `productId` come from the scope a request
 * resolved to, never from a request body. Including `assetId` makes the scheme collision-free
 * across tenants, which `product_assets.object_key`'s global uniqueness requires.
 *
 * The merchant's original filename is kept verbatim in `product_assets.file_name` for display; only
 * the sanitised form reaches a key, because a key is also a path on the `fs` driver.
 */
import { storageError } from './port.js';

/** `safeFileName` character class (design §3.1). */
export const SAFE_FILE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
export const SAFE_FILE_NAME_MAX_LENGTH = 128;
export const SAFE_FILE_NAME_FALLBACK = 'asset';

/** Shape of a full asset key, anchored so a partial match cannot pass. */
export const ASSET_OBJECT_KEY_PATTERN =
  /^stores\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/products\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/v[1-9][0-9]*\/[A-Za-z0-9._-]{1,128}$/;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Longest key any driver accepts; S3 allows 1024 bytes and the `fs` driver must not exceed PATH_MAX. */
export const MAX_OBJECT_KEY_LENGTH = 1024;

export interface AssetKeyParts {
  readonly storeId: string;
  readonly productId: string;
  readonly assetId: string;
  /** 1-based, monotonic per product (design §3.2). */
  readonly version: number;
  /** The merchant's filename; sanitised here. */
  readonly fileName: string;
}

/**
 * Reduce a merchant filename to `[A-Za-z0-9._-]`, collapse runs, trim to
 * {@link SAFE_FILE_NAME_MAX_LENGTH} and fall back to {@link SAFE_FILE_NAME_FALLBACK}.
 *
 * Leading dots and any name made only of dots are refused as well, so a sanitised name can never be
 * `.`, `..` or a hidden file on the `fs` driver.
 */
export function sanitizeFileName(input: string): string {
  if (typeof input !== 'string') return SAFE_FILE_NAME_FALLBACK;
  const collapsed = input
    .normalize('NFKD')
    // Anything outside the class becomes a single hyphen.
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    // Collapse runs of separators, keeping the first of the run.
    .replace(/-{2,}/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/_{2,}/g, '_')
    // No leading/trailing separators or dots.
    .replace(/^[._-]+/, '')
    .replace(/[._-]+$/, '')
    .slice(0, SAFE_FILE_NAME_MAX_LENGTH)
    // Truncation can leave a trailing separator again.
    .replace(/[._-]+$/, '');
  if (collapsed.length === 0 || !SAFE_FILE_NAME_PATTERN.test(collapsed)) {
    return SAFE_FILE_NAME_FALLBACK;
  }
  return collapsed;
}

/** Build the design §3.1 key. Throws when a component is not server-shaped. */
export function buildAssetObjectKey(parts: AssetKeyParts): string {
  for (const [field, value] of [
    ['storeId', parts.storeId],
    ['productId', parts.productId],
    ['assetId', parts.assetId],
  ] as const) {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value.toLowerCase())) {
      throw storageError('invalid_key', `${field} must be a UUID`, { details: { field } });
    }
  }
  if (!Number.isSafeInteger(parts.version) || parts.version < 1) {
    throw storageError('invalid_key', 'version must be a positive integer', {
      details: { field: 'version' },
    });
  }
  const storeId = parts.storeId.toLowerCase();
  const productId = parts.productId.toLowerCase();
  const assetId = parts.assetId.toLowerCase();
  const fileName = sanitizeFileName(parts.fileName);
  return `stores/${storeId}/products/${productId}/assets/${assetId}/v${parts.version}/${fileName}`;
}

/** True for a key produced by {@link buildAssetObjectKey}. */
export function isAssetObjectKey(key: string): boolean {
  return typeof key === 'string' && ASSET_OBJECT_KEY_PATTERN.test(key);
}

/**
 * True for any key a driver may touch. Looser than {@link isAssetObjectKey} because seed data and
 * tests use plain keys, but strict enough that a key can never escape the `fs` driver's root: no
 * absolute path, no empty segment, no `.`/`..` segment, no backslash, no NUL, no drive letter.
 */
export function isSafeObjectKey(key: string): boolean {
  if (typeof key !== 'string') return false;
  if (key.length === 0 || key.length > MAX_OBJECT_KEY_LENGTH) return false;
  if (key !== key.normalize('NFC')) return false;
  const segments = key.split('/');
  for (const segment of segments) {
    if (segment.length === 0) return false;
    if (segment === '.' || segment === '..') return false;
    if (!SAFE_FILE_NAME_PATTERN.test(segment)) return false;
  }
  return true;
}

/** {@link isSafeObjectKey} or throw. The key is never put in the message (THREAT_MODEL T17). */
export function assertSafeObjectKey(key: string): string {
  if (!isSafeObjectKey(key)) {
    throw storageError('invalid_key', 'object key is not a valid storage key', {
      details: { field: 'key' },
    });
  }
  return key;
}
