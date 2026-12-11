import { isAppError } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import { UINT64_MAX } from '../../src/common/encoding.js';
import { parseDecimalRate, quoteNight } from '../../src/server/quote.js';

function code(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return isAppError(error) ? error.code : `not-app-error:${String(error)}`;
  }
}

describe('quoteNight', () => {
  it('converts USD cents at an integer rate exactly (no rounding)', () => {
    // $12.34 at 2 NIGHT per USD = 24.68 NIGHT = 24_680_000 base units
    const q = quoteNight({
      priceAmountMinor: 1234n,
      priceCurrency: 'USD',
      nightPerCurrencyUnit: '2',
    });
    expect(q).toEqual({ amountBaseUnits: 24_680_000n, rounded: false });
  });

  it('uses the shared currency table (JPY has 0 minor digits) or an explicit exponent', () => {
    expect(
      quoteNight({ priceAmountMinor: 500n, priceCurrency: 'JPY', nightPerCurrencyUnit: '0.5' })
        .amountBaseUnits,
    ).toBe(250_000_000n);
    expect(
      quoteNight({
        priceAmountMinor: 500n,
        priceCurrency: 'XXX',
        minorUnitsPerCurrency: 3,
        nightPerCurrencyUnit: '1',
      }).amountBaseUnits,
    ).toBe(500_000n);
    expect(
      code(() =>
        quoteNight({ priceAmountMinor: 1n, priceCurrency: 'XXX', nightPerCurrencyUnit: '1' }),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('rounds UP to the base unit with awkward decimals', () => {
    // $0.01 at 0.000001 NIGHT/USD = 0.00000001 NIGHT -> rounds up to 1 base unit
    expect(
      quoteNight({ priceAmountMinor: 1n, priceCurrency: 'USD', nightPerCurrencyUnit: '0.000001' }),
    ).toEqual({ amountBaseUnits: 1n, rounded: true });
    // $1.00 at 0.000001 NIGHT = exactly 1 base unit, no rounding
    expect(
      quoteNight({
        priceAmountMinor: 100n,
        priceCurrency: 'USD',
        nightPerCurrencyUnit: '0.000001',
      }),
    ).toEqual({ amountBaseUnits: 1n, rounded: false });
    // $0.07 at 12345.6789 NIGHT/USD = 864.197523 NIGHT exactly
    expect(
      quoteNight({
        priceAmountMinor: 7n,
        priceCurrency: 'USD',
        nightPerCurrencyUnit: '12345.6789',
      }),
    ).toEqual({ amountBaseUnits: 864_197_523n, rounded: false });
    // $0.01 at 0.3333333 (7 dp) = 0.003333333 NIGHT = 3333.333 base units -> 3334
    expect(
      quoteNight({ priceAmountMinor: 1n, priceCurrency: 'USD', nightPerCurrencyUnit: '0.3333333' }),
    ).toEqual({ amountBaseUnits: 3334n, rounded: true });
    // $0.01 at 0.0000001 (7 dp) = 0.000000001 NIGHT = 0.001 base units -> 1 (never zero)
    expect(
      quoteNight({ priceAmountMinor: 1n, priceCurrency: 'USD', nightPerCurrencyUnit: '0.0000001' }),
    ).toEqual({ amountBaseUnits: 1n, rounded: true });
    // 1 KWD fils (3 dp) at 1 NIGHT per KWD = 0.001 NIGHT = 1000 base units
    expect(
      quoteNight({ priceAmountMinor: 1n, priceCurrency: 'KWD', nightPerCurrencyUnit: '1' })
        .amountBaseUnits,
    ).toBe(1000n);
  });

  it.each([
    ['exponent notation', '1e3'],
    ['negative', '-1'],
    ['zero', '0'],
    ['zero with decimals', '0.000'],
    ['leading dot', '.5'],
    ['trailing dot', '5.'],
    ['whitespace', ' 1'],
    ['comma', '1,5'],
    ['too many decimals', '0.0000000000000000001'],
    ['empty', ''],
    ['hex', '0x10'],
    ['infinity', 'Infinity'],
  ])('rejects a non-canonical rate: %s', (_label, rate) => {
    expect(() => parseDecimalRate(rate)).toThrow();
    expect(
      code(() =>
        quoteNight({ priceAmountMinor: 100n, priceCurrency: 'USD', nightPerCurrencyUnit: rate }),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('rejects zero and negative prices', () => {
    expect(
      code(() =>
        quoteNight({ priceAmountMinor: 0n, priceCurrency: 'USD', nightPerCurrencyUnit: '1' }),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(
      code(() =>
        quoteNight({ priceAmountMinor: -100n, priceCurrency: 'USD', nightPerCurrencyUnit: '1' }),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('accepts exactly Uint<64> max and refuses one base unit more', () => {
    // 18446744073709.551615 NIGHT at rate 1 NIGHT/USD with 0-dp currency = UINT64_MAX base units
    const okRate = '18446744073709.551615';
    expect(
      quoteNight({
        priceAmountMinor: 1n,
        priceCurrency: 'JPY',
        nightPerCurrencyUnit: okRate,
      }).amountBaseUnits,
    ).toBe(UINT64_MAX);
    expect(
      code(() =>
        quoteNight({
          priceAmountMinor: 1n,
          priceCurrency: 'JPY',
          nightPerCurrencyUnit: '18446744073709.551616',
        }),
      ),
    ).toBe('UNPROCESSABLE');
    expect(
      code(() =>
        quoteNight({
          priceAmountMinor: 10n ** 18n,
          priceCurrency: 'USD',
          nightPerCurrencyUnit: '1000000',
        }),
      ),
    ).toBe('UNPROCESSABLE');
  });
});
