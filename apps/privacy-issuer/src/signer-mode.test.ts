import { describe, expect, it } from 'vitest';

import { resolveChainSettings } from './signer-mode.js';

const ENDPOINTS = {
  networkId: 'undeployed',
  nodeUrl: 'http://127.0.0.1:9944',
  indexerUrl: 'http://127.0.0.1:8088/api/v4/graphql',
  indexerWsUrl: 'ws://127.0.0.1:8088/api/v4/graphql/ws',
  proofServerUrl: 'http://127.0.0.1:6300',
} as const;

const CONTRACT = 'a'.repeat(64);

describe('resolveChainSettings', () => {
  it('stays on the simulation when neither chain key is configured', () => {
    expect(
      resolveChainSettings({
        contractAddress: null,
        walletSeedRef: undefined,
        privateStatePassword: undefined,
        endpoints: ENDPOINTS,
      }),
    ).toBeUndefined();
  });

  it('selects chain mode only when the contract and the wallet reference are both set', () => {
    const settings = resolveChainSettings({
      contractAddress: CONTRACT,
      walletSeedRef: 'local-dev://wallet',
      privateStatePassword: 'Chain-0123456789ab!Aa',
      endpoints: ENDPOINTS,
    });
    expect(settings).toEqual({
      endpoints: ENDPOINTS,
      walletSeedRef: 'local-dev://wallet',
      privateStatePassword: 'Chain-0123456789ab!Aa',
    });
  });

  it('refuses a partial chain configuration instead of silently simulating', () => {
    expect(() =>
      resolveChainSettings({
        contractAddress: CONTRACT,
        walletSeedRef: undefined,
        privateStatePassword: 'Chain-0123456789ab!Aa',
        endpoints: ENDPOINTS,
      }),
    ).toThrow('MIDNIGHT_WALLET_SEED_REF');
    expect(() =>
      resolveChainSettings({
        contractAddress: null,
        walletSeedRef: 'local-dev://wallet',
        privateStatePassword: 'Chain-0123456789ab!Aa',
        endpoints: ENDPOINTS,
      }),
    ).toThrow('MIDNIGHT_CONTRACT_ADDRESS');
  });

  it('refuses chain mode without a private-state password', () => {
    expect(() =>
      resolveChainSettings({
        contractAddress: CONTRACT,
        walletSeedRef: 'local-dev://wallet',
        privateStatePassword: undefined,
        endpoints: ENDPOINTS,
      }),
    ).toThrow('MIDNIGHT_PRIVATE_STATE_PASSWORD');
  });
});
