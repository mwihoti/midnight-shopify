import { isAppError } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import { DEPLOYMENTS } from '../../vendor/hushh-sdk/src/networks.generated.js';
import {
  HUSHH_NETWORK_IDS,
  assertHushhNetworkId,
  hushhNetworkFromEnv,
  resolveHushhNetwork,
} from '../../src/server/network.js';

const code = (fn: () => unknown) => {
  try {
    fn();
    return undefined;
  } catch (e) {
    return isAppError(e) ? e.code : 'other';
  }
};
const ADDR_A = 'a'.repeat(64);
const ADDR_B = 'b'.repeat(64);

describe('network selection', () => {
  it('resolves the vendored preprod and undeployed deployments by id', () => {
    expect(resolveHushhNetwork('preprod')).toEqual({
      networkId: 'preprod',
      vault: DEPLOYMENTS.preprod.vault,
      registry: DEPLOYMENTS.preprod.registry,
    });
    expect(resolveHushhNetwork('undeployed').vault).toBe(DEPLOYMENTS.undeployed.vault);
    expect(HUSHH_NETWORK_IDS).toEqual(['undeployed', 'preprod']);
  });

  it('refuses mainnet in any casing (FORBIDDEN) and preview / unknown ids (VALIDATION_FAILED)', () => {
    expect(code(() => assertHushhNetworkId('mainnet'))).toBe('FORBIDDEN');
    expect(code(() => assertHushhNetworkId('MainNet'))).toBe('FORBIDDEN');
    expect(code(() => assertHushhNetworkId('midnight-mainnet-2'))).toBe('FORBIDDEN');
    expect(code(() => assertHushhNetworkId('preview'))).toBe('VALIDATION_FAILED');
    expect(code(() => assertHushhNetworkId('local'))).toBe('VALIDATION_FAILED');
    expect(code(() => assertHushhNetworkId(''))).toBe('VALIDATION_FAILED');
    expect(
      code(() => resolveHushhNetwork({ networkId: 'mainnet', vault: ADDR_A, registry: ADDR_B })),
    ).toBe('FORBIDDEN');
  });

  it('accepts a custom localnet deployment and env overrides, normalising addresses', () => {
    const custom = resolveHushhNetwork({
      networkId: 'undeployed',
      vault: `0x${ADDR_A.toUpperCase()}`,
      registry: ADDR_B,
    });
    expect(custom).toEqual({ networkId: 'undeployed', vault: ADDR_A, registry: ADDR_B });
    const fromEnv = hushhNetworkFromEnv({
      HUSHH_NETWORK: 'preprod',
      HUSHH_VAULT_ADDRESS: ADDR_A,
      HUSHH_REGISTRY_ADDRESS: undefined,
    });
    expect(fromEnv).toEqual({
      networkId: 'preprod',
      vault: ADDR_A,
      registry: DEPLOYMENTS.preprod.registry,
    });
    expect(code(() => resolveHushhNetwork('preprod', { vault: 'nope' }))).toBe('VALIDATION_FAILED');
    expect(code(() => resolveHushhNetwork('preprod', { registry: ADDR_A.slice(1) }))).toBe(
      'VALIDATION_FAILED',
    );
  });
});
