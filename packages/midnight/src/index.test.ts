import { describe, expect, it } from 'vitest';

import {
  ALLOWED_MIDNIGHT_NETWORK_IDS,
  DEFAULT_MIDNIGHT_NETWORK_ID,
  MIDNIGHT_ENDPOINT_PRESETS,
  MIDNIGHT_PACKAGE_STATUS,
  MIDNIGHT_TOOLCHAIN,
  MidnightNetworkError,
  assertTestNetworkEndpoints,
  endpointsFromEnv,
  midnightConfigFromEnv,
  networkIdFromEnv,
  parseNetworkId,
} from './index.js';

describe('@veilcommerce/midnight', () => {
  it('is honestly labelled as M0 config-only', () => {
    expect(MIDNIGHT_PACKAGE_STATUS).toContain('not implemented');
  });

  it('pins the verified toolchain tuple', () => {
    expect(MIDNIGHT_TOOLCHAIN.compactToolchain).toBe('0.37.0');
    expect(MIDNIGHT_TOOLCHAIN.compactLanguage).toBe('0.29.0');
    expect(MIDNIGHT_TOOLCHAIN.compactRuntime).toBe('0.22.0');
    expect(MIDNIGHT_TOOLCHAIN.midnightJs).toBe('6.0.0');
    expect(MIDNIGHT_TOOLCHAIN.proofServerImage).toBe('9.0.2');
  });

  describe('networkIdFromEnv', () => {
    it('defaults to undeployed when unset or blank', () => {
      expect(networkIdFromEnv({})).toBe(DEFAULT_MIDNIGHT_NETWORK_ID);
      expect(networkIdFromEnv({ MIDNIGHT_NETWORK_ID: '  ' })).toBe('undeployed');
    });

    it('normalises and accepts test networks', () => {
      expect(networkIdFromEnv({ MIDNIGHT_NETWORK_ID: 'Preview' })).toBe('preview');
      expect(networkIdFromEnv({ MIDNIGHT_NETWORK_ID: 'preprod' })).toBe('preprod');
      expect(parseNetworkId('devnet')).toBe('devnet');
    });

    it('refuses mainnet in every spelling', () => {
      for (const id of ['mainnet', 'MAINNET', 'midnight-mainnet', 'mainnet-1']) {
        expect(() => networkIdFromEnv({ MIDNIGHT_NETWORK_ID: id })).toThrow(MidnightNetworkError);
        expect(() => networkIdFromEnv({ MIDNIGHT_NETWORK_ID: id })).toThrow(/out of scope/);
      }
      expect(ALLOWED_MIDNIGHT_NETWORK_IDS).not.toContain('mainnet');
    });

    it('rejects malformed ids', () => {
      expect(() => parseNetworkId('not a slug!')).toThrow(/invalid/);
    });
  });

  it('midnightConfigFromEnv builds the Midnight.js 6 config object', () => {
    expect(midnightConfigFromEnv({ MIDNIGHT_NETWORK_ID: 'undeployed' })).toEqual({
      networkId: 'undeployed',
      ttlSeconds: 3600,
    });
  });

  describe('endpointsFromEnv', () => {
    it('falls back to the undeployed preset', () => {
      expect(endpointsFromEnv({})).toEqual(MIDNIGHT_ENDPOINT_PRESETS.undeployed);
    });

    it('env values override the preset', () => {
      const e = endpointsFromEnv({
        MIDNIGHT_NETWORK_ID: 'preview',
        MIDNIGHT_PROOF_SERVER_URL: 'http://proof.internal:6300',
      });
      expect(e.networkId).toBe('preview');
      expect(e.indexerUrl).toBe(MIDNIGHT_ENDPOINT_PRESETS.preview.indexerUrl);
      expect(e.proofServerUrl).toBe('http://proof.internal:6300');
    });

    it('requires every endpoint for networks without a preset', () => {
      expect(() => endpointsFromEnv({ MIDNIGHT_NETWORK_ID: 'preprod' })).toThrow(
        /MIDNIGHT_NODE_URL is required/,
      );
    });

    it('validates URL schemes', () => {
      expect(() =>
        endpointsFromEnv({ MIDNIGHT_INDEXER_WS_URL: 'http://127.0.0.1:8088/api/v4/graphql/ws' }),
      ).toThrow(/must use ws: or wss:/);
      expect(() => endpointsFromEnv({ MIDNIGHT_NODE_URL: 'nope' })).toThrow(/not a valid URL/);
    });

    it('never yields mainnet even with explicit endpoints', () => {
      expect(() =>
        endpointsFromEnv({
          MIDNIGHT_NETWORK_ID: 'mainnet',
          MIDNIGHT_NODE_URL: 'https://x',
          MIDNIGHT_INDEXER_URL: 'https://x',
          MIDNIGHT_INDEXER_WS_URL: 'wss://x',
          MIDNIGHT_PROOF_SERVER_URL: 'http://x',
        }),
      ).toThrow(/out of scope/);
    });
  });

  it('assertTestNetworkEndpoints keeps the legacy guard', () => {
    const base = MIDNIGHT_ENDPOINT_PRESETS.undeployed;
    expect(assertTestNetworkEndpoints({ ...base, networkId: 'Undeployed' }).networkId).toBe(
      'undeployed',
    );
    expect(() => assertTestNetworkEndpoints({ ...base, networkId: 'mainnet' })).toThrow(
      /out of scope/,
    );
  });
});
