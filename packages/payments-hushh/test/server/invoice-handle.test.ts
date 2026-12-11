import { isAppError } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import { UINT64_MAX } from '../../src/common/encoding.js';
import {
  decodeInvoiceHandle,
  encodeInvoiceHandle,
  invoiceHandleSchema,
  isInvoiceHandle,
  toUnixSeconds,
} from '../../src/server/invoice-handle.js';

const COMMITMENT =
  0x0123_4567_89ab_cdef_fedc_ba98_7654_3210_0011_2233_4455_6677_8899_aabb_ccdd_eeffn;
const HEX = '0123456789abcdeffedcba987654321000112233445566778899aabbccddeeff';

describe('invoice handle', () => {
  it('round-trips commitment, amount and expiry at second precision', () => {
    const expiresAt = new Date('2030-01-01T00:00:00.999Z');
    const handle = encodeInvoiceHandle({
      commitment: COMMITMENT,
      amountBaseUnits: 2_500_000n,
      expiresAt,
    });
    expect(handle).toBe(`hushh1:${HEX}:2500000:1893456000`);
    const decoded = decodeInvoiceHandle(handle);
    expect(decoded.commitment).toBe(COMMITMENT);
    expect(decoded.commitmentHex).toBe(HEX);
    expect(decoded.amountBaseUnits).toBe(2_500_000n);
    expect(decoded.expiresAtUnixSeconds).toBe(1_893_456_000);
    expect(decoded.expiresAt.toISOString()).toBe('2030-01-01T00:00:00.000Z');
    expect(isInvoiceHandle(handle)).toBe(true);
  });

  it('encodes the maximum Uint<64> amount and refuses one more', () => {
    const ok = encodeInvoiceHandle({ commitment: 1n, amountBaseUnits: UINT64_MAX, expiresAt: 1 });
    expect(decodeInvoiceHandle(ok).amountBaseUnits).toBe(UINT64_MAX);
    expect(() =>
      encodeInvoiceHandle({ commitment: 1n, amountBaseUnits: UINT64_MAX + 1n, expiresAt: 1 }),
    ).toThrow(RangeError);
    expect(() =>
      encodeInvoiceHandle({ commitment: 1n, amountBaseUnits: 0n, expiresAt: 1 }),
    ).toThrow(RangeError);
    expect(() =>
      encodeInvoiceHandle({ commitment: 1n, amountBaseUnits: -5n, expiresAt: 1 }),
    ).toThrow(RangeError);
  });

  it.each([
    ['wrong prefix', `hushh2:${HEX}:1:1`],
    ['upper-case hex', `hushh1:${HEX.toUpperCase()}:1:1`],
    ['short hex', `hushh1:${HEX.slice(1)}:1:1`],
    ['non-hex', `hushh1:${'g'.repeat(64)}:1:1`],
    ['negative amount', `hushh1:${HEX}:-1:1`],
    ['zero amount', `hushh1:${HEX}:0:1`],
    ['leading zero amount', `hushh1:${HEX}:01:1`],
    ['amount overflow 2^64', `hushh1:${HEX}:18446744073709551616:1`],
    ['amount with 21 digits', `hushh1:${HEX}:100000000000000000000:1`],
    ['decimal amount', `hushh1:${HEX}:1.5:1`],
    ['zero expiry', `hushh1:${HEX}:1:0`],
    ['expiry 11 digits', `hushh1:${HEX}:1:10000000000`],
    ['trailing data', `hushh1:${HEX}:1:1:extra`],
    ['trailing newline', `hushh1:${HEX}:1:1\n`],
    ['leading space', ` hushh1:${HEX}:1:1`],
    ['missing field', `hushh1:${HEX}:1`],
    ['empty', ''],
  ])('rejects a tampered handle: %s', (_label, handle) => {
    expect(invoiceHandleSchema.safeParse(handle).success).toBe(false);
    expect(isInvoiceHandle(handle)).toBe(false);
    try {
      decodeInvoiceHandle(handle);
      expect.unreachable('should throw');
    } catch (error) {
      expect(isAppError(error)).toBe(true);
      if (isAppError(error)) {
        expect(error.code).toBe('VALIDATION_FAILED');
        // Never echo the untrusted handle back.
        expect(error.message).not.toContain(HEX);
      }
    }
  });

  it('accepts the upper bound of 2^64-1 and a 10-digit expiry', () => {
    const r = invoiceHandleSchema.safeParse(`hushh1:${HEX}:18446744073709551615:9999999999`);
    expect(r.success).toBe(true);
  });

  it('toUnixSeconds floors and rejects invalid dates', () => {
    expect(toUnixSeconds(new Date(1_999))).toBe(1);
    expect(() => toUnixSeconds(new Date(Number.NaN))).toThrow(RangeError);
    expect(() =>
      encodeInvoiceHandle({ commitment: 1n, amountBaseUnits: 1n, expiresAt: new Date(0) }),
    ).toThrow(RangeError);
  });
});
