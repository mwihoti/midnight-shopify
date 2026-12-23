import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';
import {
  bytesToHex,
  openingFromWalletSignature,
  walletHolderMessage,
} from '@veilcommerce/midnight/credential';
import { describe, expect, it } from 'vitest';

import { deriveWalletOpening } from '../src/island/wallet-claim.js';

const ENTITLEMENT = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';
const PARAMS = { networkId: 'undeployed', scopeHex: 'aa'.repeat(32), entitlementId: ENTITLEMENT };
const SIGNATURE = 'f0e1'.repeat(32);

function connectedWith(
  signData: ((data: string, options: unknown) => Promise<unknown>) | undefined,
): ConnectedAPI {
  return (signData === undefined ? {} : { signData }) as unknown as ConnectedAPI;
}

describe('deriveWalletOpening', () => {
  it('signs the scoped derivation message twice and derives the opening from the signature', async () => {
    const calls: Array<{ data: string; options: unknown }> = [];
    const api = connectedWith(async (data, options) => {
      calls.push({ data, options });
      return {
        scheme: 'schnorr_bip340',
        data,
        signature: SIGNATURE,
        verifyingKey: '11'.repeat(32),
      };
    });
    const outcome = await deriveWalletOpening(api, PARAMS);
    expect(outcome).toEqual({ ok: true, opening: openingFromWalletSignature(SIGNATURE) });
    expect(calls).toHaveLength(2);
    const expectedMessage = walletHolderMessage(
      PARAMS.networkId,
      PARAMS.scopeHex,
      PARAMS.entitlementId,
    );
    for (const call of calls) {
      expect(call.data).toBe(expectedMessage);
      // The unshielded key is the only connector key that signs data (DApp Connector 4.1.0).
      expect(call.options).toEqual({ encoding: 'text', keyType: 'unshielded' });
    }
  });

  it('reports a connector without signData as unsupported', async () => {
    expect(await deriveWalletOpening(connectedWith(undefined), PARAMS)).toEqual({
      ok: false,
      reason: 'unsupported',
    });
  });

  it('reports a wallet whose two signatures differ as nondeterministic', async () => {
    let call = 0;
    const api = connectedWith(async (data) => {
      call += 1;
      return { data, signature: `${call === 1 ? 'aa' : 'bb'}`.repeat(64), verifyingKey: '' };
    });
    expect(await deriveWalletOpening(api, PARAMS)).toEqual({
      ok: false,
      reason: 'nondeterministic',
    });
  });

  it('treats a malformed signature result as nondeterministic rather than deriving from garbage', async () => {
    const api = connectedWith(async () => ({ signature: 42 }));
    expect(await deriveWalletOpening(api, PARAMS)).toEqual({
      ok: false,
      reason: 'nondeterministic',
    });
    const empty = connectedWith(async () => ({ signature: '' }));
    expect(await deriveWalletOpening(empty, PARAMS)).toEqual({
      ok: false,
      reason: 'nondeterministic',
    });
  });

  it('propagates a wallet rejection as a throw for the caller to render', async () => {
    const api = connectedWith(async () => {
      throw new Error('user rejected the signature');
    });
    await expect(deriveWalletOpening(api, PARAMS)).rejects.toThrow('user rejected');
  });

  it('derives distinct openings for distinct signatures', async () => {
    const openingOf = async (signature: string) => {
      const api = connectedWith(async (data) => ({ data, signature, verifyingKey: '' }));
      const outcome = await deriveWalletOpening(api, PARAMS);
      if (!outcome.ok) throw new Error('expected ok');
      return outcome.opening;
    };
    const a = await openingOf('ab'.repeat(64));
    const b = await openingOf('cd'.repeat(64));
    expect(bytesToHex(a.holderSecret)).not.toBe(bytesToHex(b.holderSecret));
    expect(bytesToHex(a.salt)).not.toBe(bytesToHex(b.salt));
  });
});
