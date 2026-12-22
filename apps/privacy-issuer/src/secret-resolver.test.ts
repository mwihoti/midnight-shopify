import { describe, expect, it } from 'vitest';

import { GENESIS_DEV_SEED } from '@veilcommerce/midnight/chain';

import {
  resolveIssuerSecretKey,
  resolveLocalDevSecret,
  resolveWalletSeed,
  UnsupportedSecretBackendError,
} from './secret-resolver.js';

describe('resolveLocalDevSecret', () => {
  it('is deterministic: the same name always derives the same 32-byte secret', () => {
    const a = resolveLocalDevSecret('issuer-key');
    const b = resolveLocalDevSecret('issuer-key');
    expect(a).toHaveLength(32);
    expect(a).toEqual(b);
  });

  it('different names derive different secrets', () => {
    expect(resolveLocalDevSecret('a')).not.toEqual(resolveLocalDevSecret('b'));
  });
});

describe('resolveIssuerSecretKey', () => {
  it('resolves local-dev:// references to a stable 32-byte secret', () => {
    const key = resolveIssuerSecretKey('local-dev://issuer-key');
    expect(key).toEqual(resolveLocalDevSecret('issuer-key'));
  });

  it('throws UnsupportedSecretBackendError for every other scheme', () => {
    for (const ref of [
      'vault://secret/veilcommerce/issuer/preprod',
      'arn:aws:kms:us-east-1:111111111111:key/abcd',
      'projects/p/secrets/s/versions/1',
    ]) {
      expect(() => resolveIssuerSecretKey(ref)).toThrow(UnsupportedSecretBackendError);
    }
  });
});

describe('resolveWalletSeed', () => {
  it('resolves devnet-genesis:// to the public genesis seed on undeployed', () => {
    const seed = resolveWalletSeed('devnet-genesis://undeployed', 'undeployed');
    expect(seed.length).toBe(32);
    expect(Buffer.from(seed).toString('hex')).toBe(GENESIS_DEV_SEED);
  });

  it('refuses devnet-genesis:// on every other network, including preview', () => {
    for (const network of ['preview', 'mainnet', '']) {
      expect(() => resolveWalletSeed('devnet-genesis://undeployed', network)).toThrow(
        /only valid on the undeployed network/,
      );
    }
  });

  it('keeps local-dev:// keys the same on every network', () => {
    const ref = 'local-dev://issuer-a';
    expect(resolveWalletSeed(ref, 'preview')).toEqual(resolveIssuerSecretKey(ref));
    expect(resolveWalletSeed(ref, 'undeployed')).toEqual(resolveIssuerSecretKey(ref));
  });

  it('still refuses unknown schemes', () => {
    expect(() => resolveWalletSeed('vault://wallet', 'undeployed')).toThrow(
      UnsupportedSecretBackendError,
    );
  });
});
