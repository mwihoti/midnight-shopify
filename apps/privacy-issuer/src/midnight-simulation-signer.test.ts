import { AppError } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import { MidnightSimulationSigner, parseCommitmentHex } from './midnight-simulation-signer.js';
import { resolveLocalDevSecret } from './secret-resolver.js';

const SECRET = resolveLocalDevSecret('test-issuer');
const COMMITMENT_A = 'aa'.repeat(32);
const COMMITMENT_B = 'bb'.repeat(32);

async function createSigner(): Promise<MidnightSimulationSigner> {
  return MidnightSimulationSigner.create(SECRET, {
    networkId: 'undeployed',
    redactedKeyRef: 'local-dev://***uer',
  });
}

describe('parseCommitmentHex', () => {
  it('accepts a 64-character hex string, with or without a 0x prefix', () => {
    expect(parseCommitmentHex(COMMITMENT_A)).toHaveLength(32);
    expect(parseCommitmentHex(`0x${COMMITMENT_A}`)).toEqual(parseCommitmentHex(COMMITMENT_A));
  });

  it('rejects anything that is not exactly 32 bytes of hex', () => {
    for (const bad of ['', 'not-hex', COMMITMENT_A.slice(0, -2), `${COMMITMENT_A}00`]) {
      expect(() => parseCommitmentHex(bad)).toThrow(AppError);
    }
  });
});

describe('MidnightSimulationSigner', () => {
  it('describes itself as ready, with a real (sampled) contract address', async () => {
    const signer = await createSigner();
    expect(signer.status).toBe('ready');
    const description = signer.describe();
    expect(description.status).toBe('ready');
    expect(description.networkId).toBe('undeployed');
    expect(description.contractAddress).toEqual(expect.any(String));
    expect(description.implementation).toContain('MidnightSimulationSigner');
    expect(description.keyRef).toBe('local-dev://***uer');
  });

  it('findByCommitment reports absent before issuance, issued after, revoked after revoke', async () => {
    const signer = await createSigner();
    expect(await signer.findByCommitment(COMMITMENT_A)).toEqual({ state: 'absent' });

    await signer.issue({
      storeId: 's1',
      credentialId: 'c1',
      commitment: COMMITMENT_A,
      issuanceId: 'i1',
    });
    expect(await signer.findByCommitment(COMMITMENT_A)).toEqual({
      state: 'issued',
      txId: undefined,
    });
    expect(await signer.findByCommitment(COMMITMENT_B)).toEqual({ state: 'absent' });

    await signer.revoke({
      storeId: 's1',
      credentialId: 'c1',
      commitment: COMMITMENT_A,
      reason: 'refund_confirmed',
    });
    expect(await signer.findByCommitment(COMMITMENT_A)).toEqual({
      state: 'revoked',
      txId: undefined,
    });
  });

  it('issue() returns a receipt naming the issuance id, never the holder secret or commitment', async () => {
    const signer = await createSigner();
    const receipt = await signer.issue({
      storeId: 's1',
      credentialId: 'c1',
      commitment: COMMITMENT_A,
      issuanceId: 'issuance-42',
    });
    expect(receipt.txId).toContain('issuance-42');
    expect(receipt.txId).not.toContain(COMMITMENT_A);
    expect(receipt.networkId).toBe('undeployed');
    expect(receipt.submittedAt).toBeInstanceOf(Date);
  });

  it('two signers deployed from the same secret key are still independent ledgers', async () => {
    const signerA = await createSigner();
    const signerB = await createSigner();
    await signerA.issue({
      storeId: 's1',
      credentialId: 'c1',
      commitment: COMMITMENT_A,
      issuanceId: 'i1',
    });
    expect(await signerA.findByCommitment(COMMITMENT_A)).toEqual({
      state: 'issued',
      txId: undefined,
    });
    expect(await signerB.findByCommitment(COMMITMENT_A)).toEqual({ state: 'absent' });
  });
});
