import { describe, expect, it } from 'vitest';

import {
  MAX_MINOR_UNITS,
  applyBasisPoints,
  currencyExponent,
  decimalToMinor,
  formatMoney,
  minorToDecimal,
  minorUnitsSchema,
  money,
  multiplyMinor,
  parseMinorUnits,
  serializeMoney,
  sumMinor,
} from './money.js';

describe('parseMinorUnits', () => {
  it('accepts bigint, safe integers and digit strings', () => {
    expect(parseMinorUnits(500n)).toBe(500n);
    expect(parseMinorUnits(500)).toBe(500n);
    expect(parseMinorUnits('500')).toBe(500n);
    expect(parseMinorUnits(' 42 ')).toBe(42n);
    expect(parseMinorUnits(0)).toBe(0n);
  });

  it('rejects floats, NaN, unsafe integers and non-digit strings', () => {
    expect(() => parseMinorUnits(5.01)).toThrow(TypeError);
    expect(() => parseMinorUnits(Number.NaN)).toThrow(TypeError);
    expect(() => parseMinorUnits(2 ** 53)).toThrow(TypeError);
    expect(() => parseMinorUnits('5.00')).toThrow(TypeError);
    expect(() => parseMinorUnits('1e3')).toThrow(TypeError);
    expect(() => parseMinorUnits('')).toThrow(TypeError);
  });

  it('rejects negatives unless allowed and enforces the maximum', () => {
    expect(() => parseMinorUnits(-1n)).toThrow(RangeError);
    expect(parseMinorUnits(-1n, { allowNegative: true })).toBe(-1n);
    expect(() => parseMinorUnits(MAX_MINOR_UNITS + 1n)).toThrow(RangeError);
    expect(parseMinorUnits(MAX_MINOR_UNITS)).toBe(MAX_MINOR_UNITS);
  });
});

describe('minorUnitsSchema', () => {
  it('parses valid inputs to bigint', () => {
    expect(minorUnitsSchema.parse('1234')).toBe(1234n);
    expect(minorUnitsSchema.parse(12)).toBe(12n);
  });

  it('reports a readable issue for floats', () => {
    const result = minorUnitsSchema.safeParse(1.5);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toMatch(/safe integer/);
    }
  });
});

describe('decimalToMinor', () => {
  it('parses exact decimals', () => {
    expect(decimalToMinor('5', 2)).toBe(500n);
    expect(decimalToMinor('5.00', 2)).toBe(500n);
    expect(decimalToMinor('0.1', 2)).toBe(10n);
    expect(decimalToMinor('0.10', 6)).toBe(100000n);
    expect(decimalToMinor('1234', 0)).toBe(1234n);
    expect(decimalToMinor('-2.50', 2)).toBe(-250n);
  });

  it('refuses excess precision by default (no silent rounding)', () => {
    expect(() => decimalToMinor('5.005', 2)).toThrow(RangeError);
    expect(() => decimalToMinor('1.1', 0)).toThrow(RangeError);
    // Trailing zeros beyond the exponent are fine.
    expect(decimalToMinor('5.0000', 2)).toBe(500n);
  });

  it('rounds explicitly with named modes', () => {
    expect(decimalToMinor('5.005', 2, 'half_up')).toBe(501n);
    expect(decimalToMinor('5.004', 2, 'half_up')).toBe(500n);
    expect(decimalToMinor('5.005', 2, 'half_even')).toBe(500n);
    expect(decimalToMinor('5.015', 2, 'half_even')).toBe(502n);
    expect(decimalToMinor('5.0051', 2, 'half_even')).toBe(501n);
    expect(decimalToMinor('5.009', 2, 'down')).toBe(500n);
    expect(decimalToMinor('5.001', 2, 'up')).toBe(501n);
  });

  it('rejects malformed input', () => {
    expect(() => decimalToMinor('abc', 2)).toThrow(TypeError);
    expect(() => decimalToMinor('1,000', 2)).toThrow(TypeError);
    expect(() => decimalToMinor('.5', 2)).toThrow(TypeError);
    expect(() => decimalToMinor('5', -1)).toThrow(RangeError);
  });
});

describe('minorToDecimal', () => {
  it('formats with the right exponent', () => {
    expect(minorToDecimal(500n, 2)).toBe('5.00');
    expect(minorToDecimal(5n, 2)).toBe('0.05');
    expect(minorToDecimal(0n, 2)).toBe('0.00');
    expect(minorToDecimal(1234n, 0)).toBe('1234');
    expect(minorToDecimal(-250n, 2)).toBe('-2.50');
    expect(minorToDecimal(5_000_000n, 6)).toBe('5.000000');
  });

  it('round-trips with decimalToMinor', () => {
    for (const sample of ['0.01', '19.99', '1000000.00', '0.00']) {
      expect(minorToDecimal(decimalToMinor(sample, 2), 2)).toBe(sample);
    }
  });
});

describe('arithmetic helpers', () => {
  it('multiplies and sums without floats', () => {
    expect(multiplyMinor(1999n, 3)).toBe(5997n);
    expect(multiplyMinor(1999n, 0)).toBe(0n);
    expect(sumMinor([100n, 200n, 300n])).toBe(600n);
    expect(sumMinor([])).toBe(0n);
  });

  it('guards overflow and bad quantities', () => {
    expect(() => multiplyMinor(MAX_MINOR_UNITS, 2)).toThrow(RangeError);
    expect(() => multiplyMinor(1n, -1)).toThrow(RangeError);
    expect(() => multiplyMinor(1n, 1.5)).toThrow(RangeError);
    expect(() => sumMinor([MAX_MINOR_UNITS, 1n])).toThrow(RangeError);
  });

  it('applies basis points with half-up rounding', () => {
    expect(applyBasisPoints(10_000n, 250)).toBe(250n); // 2.5 % of 100.00
    expect(applyBasisPoints(1n, 5000)).toBe(1n); // 0.5 -> rounds up
    expect(applyBasisPoints(1n, 4999)).toBe(0n);
    expect(applyBasisPoints(0n, 10_000)).toBe(0n);
    expect(() => applyBasisPoints(1n, -1)).toThrow(RangeError);
  });
});

describe('Money', () => {
  it('builds, formats and serialises', () => {
    const price = money('500', 'usd');
    expect(price).toEqual({ amountMinor: 500n, currency: 'USD' });
    expect(formatMoney(price)).toBe('5.00 USD');
    expect(serializeMoney(price)).toEqual({ amountMinor: '500', currency: 'USD' });
    expect(formatMoney(money(1_500_000n, 'USDC'))).toBe('1.500000 USDC');
    expect(formatMoney(money(1200n, 'JPY'))).toBe('1200 JPY');
  });

  it('knows exponents and rejects unknown currencies', () => {
    expect(currencyExponent('usd')).toBe(2);
    expect(currencyExponent('BTC')).toBe(8);
    expect(() => currencyExponent('XXX')).toThrow(RangeError);
  });
});
