/**
 * Browser-safe credential primitives shared by the buyer island, the API and the tests.
 *
 * Nothing here touches the network, a wallet or the filesystem. Every value the platform stores or
 * sends for a credential is derived here so that the buyer's device and the server can never disagree
 * about a scope, an entitlement encoding or a claim message.
 */
import { pureCircuits } from '@veilcommerce/contracts-purchase-entitlement/pure';
import { sha256 } from '@noble/hashes/sha2.js';
import nacl from 'tweetnacl';

const enc = new TextEncoder();

export const BYTES32 = 32;

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const normalized = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]*$/.test(normalized) || normalized.length % 2 !== 0) {
    throw new Error('not a hex string');
  }
  const out = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Scope a credential is issued under: one per store, so a proof cannot be replayed across stores. */
export function storeScope(storeId: string): Uint8Array {
  return sha256(enc.encode(`veilcommerce:scope:v1|${storeId}`));
}

/**
 * Encodes an entitlement uuid as a 32-byte circuit value: the 16 uuid bytes followed by 16 zero bytes.
 * Injective, so two entitlements never share a contract-level identity.
 */
export function entitlementIdBytes(entitlementId: string): Uint8Array {
  const hex = entitlementId.replaceAll('-', '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error('entitlement id must be a uuid');
  const out = new Uint8Array(BYTES32);
  out.set(hexToBytes(hex), 0);
  return out;
}

export interface CredentialOpening {
  readonly holderSecret: Uint8Array;
  readonly salt: Uint8Array;
  readonly scope: Uint8Array;
  readonly entitlementId: Uint8Array;
}

/** The commitment published by `issue()`: persistentCommit over (holder, scope, entitlement) with the salt. */
export function commitmentFor(opening: CredentialOpening): Uint8Array {
  return pureCircuits.entitlementCommitment(
    opening.holderSecret,
    opening.scope,
    opening.entitlementId,
    opening.salt,
  );
}

/** The public record `proveEntitlement` writes for a challenge; a verifier checks it through the indexer. */
export function proofRecordFor(
  challenge: Uint8Array,
  scope: Uint8Array,
  entitlementId: Uint8Array,
): Uint8Array {
  return pureCircuits.proofRecord(challenge, scope, entitlementId);
}

/**
 * The message the holder signs to bind a claim to their device key. `v2` (THREAT_MODEL T11) added
 * the server-issued one-time challenge: with only caller-chosen values (`v1`), a captured request
 * stayed valid forever; the challenge pins the signature to this server and this moment. `v1` is
 * gone on purpose - signatures are verified at claim time and never stored, so no persisted data
 * spoke the old format and the server refuses anything but the current one.
 */
export function claimMessage(
  entitlementId: string,
  commitmentHex: string,
  challengeHex: string,
): Uint8Array {
  return Uint8Array.from(
    enc.encode(
      `veilcommerce:credential-claim:v2|${entitlementId}|${commitmentHex}|${challengeHex}`,
    ),
  );
}

/**
 * The holder's binding key, derived from the holder secret. It never leaves the buyer's device; the
 * server stores only the public half, and only to check later holder-signed requests.
 */
export function holderBindingKeyPair(holderSecret: Uint8Array): nacl.SignKeyPair {
  const seed = sha256(
    new Uint8Array([...enc.encode('veilcommerce:holder-binding:v1|'), ...holderSecret]),
  );
  return nacl.sign.keyPair.fromSeed(seed);
}

export function holderPublicKeyHex(holderSecret: Uint8Array): string {
  return bytesToHex(holderBindingKeyPair(holderSecret).publicKey);
}

export function signClaim(
  holderSecret: Uint8Array,
  entitlementId: string,
  commitmentHex: string,
  challengeHex: string,
): string {
  const keyPair = holderBindingKeyPair(holderSecret);
  return bytesToHex(
    nacl.sign.detached(claimMessage(entitlementId, commitmentHex, challengeHex), keyPair.secretKey),
  );
}

export function verifyClaimSignature(input: {
  holderPublicKeyHex: string;
  entitlementId: string;
  commitmentHex: string;
  challengeHex: string;
  signatureHex: string;
}): boolean {
  try {
    const publicKey = hexToBytes(input.holderPublicKeyHex);
    const signature = hexToBytes(input.signatureHex);
    if (
      publicKey.length !== nacl.sign.publicKeyLength ||
      signature.length !== nacl.sign.signatureLength
    ) {
      return false;
    }
    return nacl.sign.detached.verify(
      claimMessage(input.entitlementId, input.commitmentHex, input.challengeHex),
      signature,
      publicKey,
    );
  } catch {
    return false;
  }
}
