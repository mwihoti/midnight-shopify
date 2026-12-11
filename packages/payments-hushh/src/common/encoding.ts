// Platform-neutral constants and encodings shared by the server adapter and the browser island.
// No Node imports here: this file is part of the `./client` entry.

/** Settlement asset symbol used in Invoice.expected / payTo. */
export const NIGHT_ASSET = 'NIGHT';
/** NIGHT has 6 decimal places (1 NIGHT = 1_000_000 base units), as in the Hushh SDK. */
export const NIGHT_DECIMALS = 6;
export const NIGHT_BASE_UNITS_PER_NIGHT = 1_000_000n;
/** The vault stores tip amounts as `Uint<64>`. */
export const UINT64_MAX: bigint = (1n << 64n) - 1n;

const FIELD_BYTES = 32;
const FIELD_HEX_RE = /^[0-9a-f]{64}$/;

/** `Invoice.expected.network` / `payTo.network` for a Midnight network id, e.g. `midnight-preprod`. */
export function midnightNetworkString(networkId: string): string {
  return `midnight-${networkId}`;
}

/**
 * 64 lower-case hex characters, most-significant byte first: the same encoding upstream `commitmentHex()`
 * uses for commitments (it writes the 32-byte little-endian field and reverses it). Used for `rho`,
 * commitments and tip public keys in pay instructions and invoice handles.
 */
export function fieldToHex(value: bigint): string {
  if (value < 0n || value >= 1n << 256n) {
    throw new RangeError('field element must fit in 32 bytes');
  }
  return value.toString(16).padStart(FIELD_BYTES * 2, '0');
}

/** Inverse of {@link fieldToHex}; strict: exactly 64 lower-case hex characters, no prefix. */
export function hexToField(hex: string): bigint {
  if (!FIELD_HEX_RE.test(hex)) {
    throw new TypeError('expected 64 lower-case hex characters');
  }
  return BigInt(`0x${hex}`);
}

export function isFieldHex(value: string): boolean {
  return FIELD_HEX_RE.test(value);
}

/** Encode bytes (box public keys, addresses) as lower-case hex. */
export function bytesToHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

/** Strict inverse of {@link bytesToHex} with an exact expected byte length. */
export function hexToBytesExact(hex: string, length: number): Uint8Array {
  if (hex.length !== length * 2 || !/^[0-9a-f]*$/.test(hex)) {
    throw new TypeError(`expected ${length * 2} lower-case hex characters`);
  }
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Parse a non-negative integer string into a bigint bounded by `Uint<64>`. */
export function parseUint64(value: string): bigint {
  if (!/^(0|[1-9]\d*)$/.test(value)) {
    throw new TypeError('expected a canonical non-negative integer string');
  }
  const n = BigInt(value);
  if (n > UINT64_MAX) throw new RangeError('value exceeds Uint<64>');
  return n;
}

/** True when a network id names a mainnet in any casing (refused everywhere in this package). */
export function isMainnetLike(networkId: string): boolean {
  return networkId.toLowerCase().includes('mainnet');
}
