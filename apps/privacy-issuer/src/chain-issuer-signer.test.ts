import { describe, expect, it, vi } from 'vitest';

import type { PurchaseEntitlementIssuerChain } from '@veilcommerce/midnight/chain';
import { AppError } from '@veilcommerce/shared';

import { ChainIssuerSigner } from './chain-issuer-signer.js';

const COMMITMENT = `0x${'c'.repeat(64)}`;
const COMMITMENT_HEX = 'c'.repeat(64);

function fakeChain(status: 'absent' | 'issued' | 'revoked' | 'indexer-down') {
  const lookup =
    status === 'indexer-down'
      ? vi.fn(async () => {
          throw new Error('indexer timed out');
        })
      : vi.fn(async () => status);
  const issue = vi.fn(async () => ({ txId: 'tx-issue', blockHeight: 7 }));
  const revoke = vi.fn(async () => ({ txId: 'tx-revoke', blockHeight: 9 }));
  const chain = {
    findByCommitment: lookup,
    issue,
    revoke,
  } as unknown as PurchaseEntitlementIssuerChain;
  return { chain, lookup, issue, revoke };
}

function signerFor(chain: PurchaseEntitlementIssuerChain): ChainIssuerSigner {
  return new ChainIssuerSigner(chain, {} as never, {
    networkId: 'undeployed',
    redactedKeyRef: 'local-dev://…',
    endpoints: {} as never,
    contractAddress: 'a'.repeat(64),
    issuerSecretKey: new Uint8Array(32),
    walletSeed: new Uint8Array(32),
    privateStatePassword: 'Chain-0123456789ab!Aa',
  });
}

const request = { storeId: 's', credentialId: 'c', commitment: COMMITMENT, issuanceId: 'i' };
const revocation = { ...request, reason: 'refund_confirmed' as const };

describe('ChainIssuerSigner', () => {
  it('submits issue() only for a commitment the ledger has never seen', async () => {
    const { chain, issue } = fakeChain('absent');
    const receipt = await signerFor(chain).issue(request);
    expect(issue).toHaveBeenCalledWith(COMMITMENT_HEX);
    expect(receipt.txId).toBe('tx-issue');
    expect(receipt.contractAddress).toBe('a'.repeat(64));
  });

  it('refuses to issue a commitment that is already on the ledger, without submitting', async () => {
    for (const state of ['issued', 'revoked'] as const) {
      const { chain, issue } = fakeChain(state);
      await expect(signerFor(chain).issue(request)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(issue).not.toHaveBeenCalled();
    }
  });

  it('never submits when the ledger cannot be read', async () => {
    const { chain, issue } = fakeChain('indexer-down');
    const error = await signerFor(chain)
      .issue(request)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('UPSTREAM_UNAVAILABLE');
    expect(issue).not.toHaveBeenCalled();
  });

  it('revokes only an issued, unrevoked commitment', async () => {
    const issued = fakeChain('issued');
    expect((await signerFor(issued.chain).revoke(revocation)).txId).toBe('tx-revoke');
    expect(issued.revoke).toHaveBeenCalledWith(COMMITMENT_HEX);

    for (const state of ['absent', 'revoked'] as const) {
      const { chain, revoke } = fakeChain(state);
      await expect(signerFor(chain).revoke(revocation)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(revoke).not.toHaveBeenCalled();
    }
  });

  it('reports the ledger state without a fabricated transaction id', async () => {
    const { chain } = fakeChain('issued');
    expect(await signerFor(chain).findByCommitment(COMMITMENT)).toEqual({
      state: 'issued',
      txId: undefined,
    });
  });

  it('rejects a malformed commitment before touching the chain', async () => {
    const { chain, lookup } = fakeChain('absent');
    await expect(signerFor(chain).findByCommitment('not-hex')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(lookup).not.toHaveBeenCalled();
  });
});
