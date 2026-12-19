import { describe, expect, it } from 'vitest';

import { assertSameNetwork, assertTestNetwork } from '../src/island/network.js';

describe('network guard', () => {
  it('refuses mainnet ids in any casing', () => {
    expect(() => assertTestNetwork('mainnet')).toThrow();
    expect(() => assertTestNetwork('Midnight-MainNet')).toThrow();
  });

  it('accepts test networks and normalises case', () => {
    expect(assertTestNetwork(' Undeployed ')).toBe('undeployed');
    expect(assertTestNetwork('preview')).toBe('preview');
  });

  it('refuses a wallet on a different network', () => {
    expect(() => assertSameNetwork('preview', 'undeployed')).toThrow();
    expect(() => assertSameNetwork('undeployed', 'undeployed')).not.toThrow();
  });
});
