import { describe, expect, it } from 'vitest';

import * as Vault from '../../vendor/hushh-sdk/src/contracts/vault.js';
import { randomBytes32 } from '../../vendor/hushh-sdk/src/hex.js';
import { deriveKeys } from '../../vendor/hushh-sdk/src/keys.js';
import { commitmentHex, newTip } from '../../vendor/hushh-sdk/src/notes.js';
import {
  RHO_MAX,
  RHO_RANDOM_BYTES,
  bytesToHex,
  expectedCommitment,
  fieldToHex,
  hexToBytesExact,
  hexToField,
  isFieldHex,
  randomRho,
} from '../../src/server/rho.js';

describe('randomRho', () => {
  it('reads 31 random bytes little-endian, like upstream', () => {
    const bytes = Uint8Array.from({ length: 31 }, (_, i) => i + 1); // 01 02 ... 1f
    const rho = randomRho((n) => {
      expect(n).toBe(RHO_RANDOM_BYTES);
      return bytes;
    });
    // LE: byte 0 is the least significant.
    let expected = 0n;
    for (let i = 30; i >= 0; i--) expected = (expected << 8n) | BigInt(bytes[i]!);
    expect(rho).toBe(expected);
    expect(rho & 0xffn).toBe(1n);
  });

  it('never exceeds 2^248-1 and is unpredictable across draws', () => {
    expect(randomRho(() => new Uint8Array(31).fill(0xff))).toBe(RHO_MAX);
    const a = randomRho();
    const b = randomRho();
    expect(a).not.toBe(b);
    expect(a).toBeLessThanOrEqual(RHO_MAX);
    expect(b).toBeLessThanOrEqual(RHO_MAX);
  });

  it('refuses a random source returning the wrong length', () => {
    expect(() => randomRho(() => new Uint8Array(32))).toThrow(RangeError);
  });
});

describe('field hex', () => {
  it('matches upstream commitmentHex byte for byte', () => {
    const keys = deriveKeys(randomBytes32());
    const tip = newTip(keys.tipPk, 5n);
    expect(fieldToHex(tip.commitment)).toBe(commitmentHex(tip.commitment));
    expect(fieldToHex(tip.rho)).toBe(commitmentHex(tip.rho));
    expect(fieldToHex(0n)).toBe('0'.repeat(64));
    expect(fieldToHex(1n)).toBe(`${'0'.repeat(63)}1`);
  });

  it('round-trips and is strict on input', () => {
    const v = (1n << 255n) + 12345n;
    expect(hexToField(fieldToHex(v))).toBe(v);
    expect(isFieldHex(fieldToHex(v))).toBe(true);
    expect(() => hexToField('0x' + '0'.repeat(64))).toThrow(TypeError);
    expect(() => hexToField('A'.repeat(64))).toThrow(TypeError);
    expect(() => hexToField('0'.repeat(63))).toThrow(TypeError);
    expect(() => fieldToHex(1n << 256n)).toThrow(RangeError);
    expect(() => fieldToHex(-1n)).toThrow(RangeError);
  });

  it('bytes hex helpers are exact-length', () => {
    const b = Uint8Array.from([0, 1, 254, 255]);
    expect(bytesToHex(b)).toBe('0001feff');
    expect(Array.from(hexToBytesExact('0001feff', 4))).toEqual([0, 1, 254, 255]);
    expect(() => hexToBytesExact('0001feff', 3)).toThrow(TypeError);
    expect(() => hexToBytesExact('0001FEFF', 4)).toThrow(TypeError);
  });
});

describe('expectedCommitment', () => {
  it('is the vault pure circuit note_commitment', () => {
    const keys = deriveKeys(randomBytes32());
    const rho = randomRho();
    expect(expectedCommitment(keys.tipPk, rho)).toBe(
      Vault.pureCircuits.note_commitment(keys.tipPk, rho),
    );
    expect(expectedCommitment(keys.tipPk, rho)).not.toBe(expectedCommitment(keys.tipPk, rho + 1n));
  });
});
