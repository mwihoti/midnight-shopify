import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  bytesToHex,
  commitmentFor,
  entitlementIdBytes,
  holderPublicKeyHex,
  signClaim,
  storeScope,
  verifyClaimSignature,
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
});
