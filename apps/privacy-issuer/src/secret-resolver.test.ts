import { describe, expect, it } from 'vitest';


import {
  resolveIssuerSecretKey,
  resolveLocalDevSecret,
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
