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
    const amount = {
      asset: 'USDC',
      network: 'base-sepolia',
      amountBaseUnits: 10_000_000n,
      decimals: 6,
    };
    const stored = formatStoredAssetAmount(amount);
    expect(stored).toBe('10.000000');
    // Simulate what Postgres actually returns for a numeric(38,18) column: padded to 18 dp.
    const padded = `${stored}000000000000`;
    expect(parseStoredAssetAmount('USDC', 'base-sepolia', padded)).toEqual(amount);
  });

  it('rejects a decimals mismatch against the known asset precision', () => {
    expect(() =>
      formatStoredAssetAmount({ asset: 'USDC', network: 'x', amountBaseUnits: 1n, decimals: 8 }),
    ).toThrow(/has 6 decimals/);
  });
});
