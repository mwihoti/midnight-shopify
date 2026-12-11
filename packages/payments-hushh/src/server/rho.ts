// Server-side note randomness for the Hushh vault.
//
// In plain Hushh the SENDER draws `rho`. VeilCommerce inverts that: the server draws `rho` at invoice
// time so it can pre-compute the commitment `note_commitment(merchantTipPk, rho)` the buyer must deposit
// under, and later recognise the deposit in the vault ledger. `rho` is handed to the buyer in the pay
// instructions and persisted by the caller (payment_attempts.provider_data) so the merchant can recover a
// tip whose inbox ciphertext was malformed. Knowing `rho` alone never allows a claim: the vault's `claim`
// circuit also needs the merchant's tip secret key (`owner_key(sk) == merchantTipPk`).
import * as Vault from '../../vendor/hushh-sdk/src/contracts/vault.js';

export {
  bytesToHex,
  fieldToHex,
  hexToBytesExact,
  hexToField,
  isFieldHex,
} from '../common/encoding.js';

/** Bytes a random source must return; `crypto.getRandomValues` fits. */
export type RandomBytes = (length: number) => Uint8Array;

export const RHO_RANDOM_BYTES = 31;
/** Largest value `randomRho()` can produce (31 random bytes, little-endian): always below the field modulus. */
export const RHO_MAX: bigint = (1n << 248n) - 1n;

export function defaultRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/**
 * Draw a fresh note randomness exactly like upstream `randomRho()`: 31 random bytes read little-endian,
 * so the value is always below the BLS12-381 scalar field modulus without a reduction step.
 */
export function randomRho(random: RandomBytes = defaultRandomBytes): bigint {
  const bytes = random(RHO_RANDOM_BYTES);
  if (bytes.length !== RHO_RANDOM_BYTES) {
    throw new RangeError(
      `random source returned ${bytes.length} bytes, expected ${RHO_RANDOM_BYTES}`,
    );
  }
  let x = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) x = (x << 8n) | BigInt(bytes[i]!);
  return x;
}

/**
 * The commitment a buyer must deposit under so the merchant (owner of `merchantTipPk`) can claim with `rho`:
 * `transientHash([pad(32,"hushh:tip:v1"), merchantTipPk, rho])`, computed by our own Compact 0.36.1 build of
 * `hushh_vault.compact` (test/compat.test.ts proves it matches the preprod deployment).
 */
export function expectedCommitment(merchantTipPk: bigint, rho: bigint): bigint {
  return Vault.pureCircuits.note_commitment(merchantTipPk, rho);
}
