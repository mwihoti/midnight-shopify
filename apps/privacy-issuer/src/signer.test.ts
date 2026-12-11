import { describe, expect, it } from 'vitest';

import { IssuerNotConfiguredError, NotConfiguredSigner } from './signer.js';

const STORE = '0f6c6c3a-2f7e-4c1a-9f0e-6b4d5a1e2c3d';
const CRED = '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a';

describe('NotConfiguredSigner', () => {
  const signer = new NotConfiguredSigner({
    networkId: 'undeployed',
    contractAddress: null,
    redactedKeyRef: 'local-dev://***lder',
  });

  it('describes itself honestly', () => {
    expect(signer.status).toBe('not_configured');
    expect(signer.describe()).toEqual({
      status: 'not_configured',
      networkId: 'undeployed',
      contractAddress: null,
      keyRef: 'local-dev://***lder',
      implementation: 'NotConfiguredSigner (M0 placeholder, no keys, no chain calls)',
    });
  });

  it('throws a clear error for every operation', async () => {
    await expect(
      signer.issue({ storeId: STORE, credentialId: CRED, commitment: 'c0ffee', issuanceId: 'i1' }),
    ).rejects.toBeInstanceOf(IssuerNotConfiguredError);
    await expect(
      signer.revoke({
        storeId: STORE,
        credentialId: CRED,
        commitment: 'c0ffee',
        reason: 'refund_confirmed',
      }),
    ).rejects.toThrow(/not configured.*revoke.*M5/s);
    await expect(signer.findByCommitment('c0ffee')).rejects.toThrow(IssuerNotConfiguredError);
  });
});
