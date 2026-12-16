import { describe, expect, it } from 'vitest';

import {
  decimalsForAsset,
  formatStoredAssetAmount,
  parseStoredAssetAmount,
} from './asset-amount.js';

describe('asset-amount', () => {
  it('knows the decimals of every M3 asset', () => {
    expect(decimalsForAsset('USDC')).toBe(6);
    expect(decimalsForAsset('usdc')).toBe(6);
    expect(decimalsForAsset('NIGHT')).toBe(6);
  });

  it('rejects an unknown asset', () => {
    expect(() => decimalsForAsset('DOGE')).toThrow(/unknown asset/);
  });

  it('round-trips through the stored decimal string, including past a numeric(38,18) pad', () => {
