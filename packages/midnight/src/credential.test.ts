import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  bytesToHex,
  commitmentFor,
  entitlementIdBytes,
  holderPublicKeyHex,
  openingFromWalletSignature,
  signClaim,
  storeScope,
  verifyClaimSignature,
  walletHolderMessage,
} from './credential.js';

const ENTITLEMENT = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';
const OTHER_ENTITLEMENT = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6c';

describe('credential primitives', () => {
  it('encodes entitlement uuids injectively into 32 bytes', () => {
    const a = entitlementIdBytes(ENTITLEMENT);
    expect(a).toHaveLength(32);
    expect(bytesToHex(a.subarray(16))).toBe('00'.repeat(16));
    expect(bytesToHex(entitlementIdBytes(OTHER_ENTITLEMENT))).not.toBe(bytesToHex(a));
    expect(() => entitlementIdBytes('not-a-uuid')).toThrow('uuid');
  });

  it('scopes credentials per store', () => {
    expect(bytesToHex(storeScope('store-a'))).not.toBe(bytesToHex(storeScope('store-b')));
    expect(bytesToHex(storeScope('store-a'))).toBe(bytesToHex(storeScope('store-a')));
  });

  it('derives a stable 32-byte commitment from the opening', () => {
    const opening = {
      holderSecret: randomBytes(32),
      salt: randomBytes(32),
      scope: storeScope('store-a'),
      entitlementId: entitlementIdBytes(ENTITLEMENT),
    };
    const first = bytesToHex(commitmentFor(opening));
    expect(first).toHaveLength(64);
    expect(bytesToHex(commitmentFor(opening))).toBe(first);
    expect(bytesToHex(commitmentFor({ ...opening, salt: randomBytes(32) }))).not.toBe(first);
  });

  it('accepts a holder-signed claim and rejects any other key, entitlement, commitment, challenge or signature', () => {
    const holderSecret = randomBytes(32);
    const commitment = bytesToHex(
      commitmentFor({
        holderSecret,
        salt: randomBytes(32),
        scope: storeScope('store-a'),
        entitlementId: entitlementIdBytes(ENTITLEMENT),
      }),
    );
    const challenge = bytesToHex(randomBytes(32));
    const publicKey = holderPublicKeyHex(holderSecret);
    const signatureHex = signClaim(holderSecret, ENTITLEMENT, commitment, challenge);
    const valid = {
      holderPublicKeyHex: publicKey,
      entitlementId: ENTITLEMENT,
      commitmentHex: commitment,
      challengeHex: challenge,
      signatureHex,
    };

    expect(verifyClaimSignature(valid)).toBe(true);
    expect(verifyClaimSignature({ ...valid, entitlementId: OTHER_ENTITLEMENT })).toBe(false);
    expect(verifyClaimSignature({ ...valid, commitmentHex: '00'.repeat(32) })).toBe(false);
    // The server-issued nonce is part of the message (claimMessage v2, T11): a signature over one
    // challenge must not verify for another.
    expect(verifyClaimSignature({ ...valid, challengeHex: bytesToHex(randomBytes(32)) })).toBe(
      false,
    );
    expect(
      verifyClaimSignature({ ...valid, holderPublicKeyHex: holderPublicKeyHex(randomBytes(32)) }),
    ).toBe(false);
    expect(verifyClaimSignature({ ...valid, signatureHex: '00'.repeat(64) })).toBe(false);
    expect(verifyClaimSignature({ ...valid, signatureHex: 'zz' })).toBe(false);
  });

  it('scopes the wallet derivation message per network, store scope and entitlement', () => {
    const scopeHex = bytesToHex(storeScope('store-a'));
    const message = walletHolderMessage('undeployed', scopeHex, ENTITLEMENT);
    expect(message).toBe(
      'VeilCommerce credential key. Only approve this request on your own order page.\n' +
        `veilcommerce:wallet-holder:v1|undeployed|${scopeHex}|${ENTITLEMENT}`,
    );
    expect(walletHolderMessage('preview', scopeHex, ENTITLEMENT)).not.toBe(message);
    expect(walletHolderMessage('undeployed', scopeHex, OTHER_ENTITLEMENT)).not.toBe(message);
  });

  it('refuses derivation-message fields that could forge another field or the warning line', () => {
    const scopeHex = bytesToHex(storeScope('store-a'));
    expect(() => walletHolderMessage('undeployed|preview', scopeHex, ENTITLEMENT)).toThrow(
      'networkId',
    );
    expect(() => walletHolderMessage('undeployed\nmainnet', scopeHex, ENTITLEMENT)).toThrow(
      'networkId',
    );
    expect(() => walletHolderMessage('undeployed', `${scopeHex}|x`, ENTITLEMENT)).toThrow(
      'scopeHex',
    );
    expect(() => walletHolderMessage('undeployed', scopeHex, `${ENTITLEMENT}\n`)).toThrow(
      'entitlementId',
    );
  });

  it('derives a stable, domain-separated opening from a wallet signature', () => {
    const signature = bytesToHex(randomBytes(64));
    const opening = openingFromWalletSignature(signature);
    expect(opening.holderSecret).toHaveLength(32);
    expect(opening.salt).toHaveLength(32);
    // Deterministic: the same wallet signature re-derives the same opening (the restore path).
    expect(openingFromWalletSignature(signature)).toEqual(opening);
    // Secret and salt come from distinct HKDF infos, never collide.
    expect(bytesToHex(opening.holderSecret)).not.toBe(bytesToHex(opening.salt));
    // A different signature (another wallet, message or scheme) yields an unrelated opening.
    const other = openingFromWalletSignature(bytesToHex(randomBytes(64)));
    expect(bytesToHex(other.holderSecret)).not.toBe(bytesToHex(opening.holderSecret));
    expect(bytesToHex(other.salt)).not.toBe(bytesToHex(opening.salt));
  });

  it('refuses to derive an opening from a short signature value, accepting the 64-character boundary', () => {
    expect(() => openingFromWalletSignature('')).toThrow('too short');
    expect(() => openingFromWalletSignature('ab'.repeat(16))).toThrow('too short');
    expect(() => openingFromWalletSignature('a'.repeat(63))).toThrow('too short');
    expect(openingFromWalletSignature('a'.repeat(64)).holderSecret).toHaveLength(32);
  });
});
