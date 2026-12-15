import { minorUnitsSchema } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PRICE_EXPONENT,
  formatProductPrice,
  priceExponent,
  priceInputValue,
  toPriceMinor,
} from './price';

describe('toPriceMinor', () => {
  it('converts a two-decimal currency', () => {
    expect(toPriceMinor('5.00', 'USD')).toEqual({ ok: true, priceMinor: '500' });
    expect(toPriceMinor('9.99', 'EUR')).toEqual({ ok: true, priceMinor: '999' });
    expect(toPriceMinor('12', 'USD')).toEqual({ ok: true, priceMinor: '1200' });
    expect(toPriceMinor('0', 'USD')).toEqual({ ok: true, priceMinor: '0' });
    expect(toPriceMinor('  7.5 ', 'USD')).toEqual({ ok: true, priceMinor: '750' });
  });

  it('converts a zero-exponent currency without inventing decimals', () => {
    expect(toPriceMinor('500', 'JPY')).toEqual({ ok: true, priceMinor: '500' });
  });

  it('produces a string the shared wire schema accepts', () => {
    const result = toPriceMinor('5.00', 'USD');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(minorUnitsSchema.parse(result.priceMinor)).toBe(500n);
  });

  it('refuses an empty price rather than defaulting to zero', () => {
    expect(toPriceMinor('', 'USD').ok).toBe(false);
    expect(toPriceMinor('   ', 'USD').ok).toBe(false);
  });

  it('refuses a negative price', () => {
    const result = toPriceMinor('-1.00', 'USD');
    expect(result).toEqual({ ok: false, message: 'A price cannot be negative.' });
  });

  it('refuses text, thousands separators and a second decimal point', () => {
    for (const raw of ['free', '1,000', '1.2.3', '1e3', '0x10', '5.']) {
      expect(toPriceMinor(raw, 'USD').ok).toBe(false);
    }
  });

  it('refuses excess precision instead of rounding it away', () => {
    const result = toPriceMinor('1.005', 'USD');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('at most 2 decimals');
  });

  it('names the no-decimal rule for a zero-exponent currency', () => {
    const result = toPriceMinor('500.5', 'JPY');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('JPY prices have no decimals');
  });

  it('refuses an amount above the shared maximum', () => {
    const result = toPriceMinor('10000000000000000000', 'USD');
    expect(result).toEqual({ ok: false, message: 'That price is too large.' });
  });

  it('falls back to two decimals for a currency the shared table does not list', () => {
    // `currencyExponent('SEK')` throws; the API accepts any ISO 4217 code, so the form must not.
    expect(priceExponent('SEK')).toBe(DEFAULT_PRICE_EXPONENT);
    expect(toPriceMinor('1.23', 'SEK')).toEqual({ ok: true, priceMinor: '123' });
    expect(toPriceMinor('1.234', 'SEK').ok).toBe(false);
  });
});

describe('priceInputValue', () => {
  it('turns a DTO price back into the decimal the form shows', () => {
    expect(priceInputValue('500', 'USD')).toBe('5.00');
    expect(priceInputValue('0', 'USD')).toBe('0.00');
    expect(priceInputValue('500', 'JPY')).toBe('500');
  });

  it('round-trips with toPriceMinor', () => {
    const minor = toPriceMinor('123.45', 'USD');
    expect(minor.ok).toBe(true);
    if (!minor.ok) return;
    expect(priceInputValue(minor.priceMinor, 'USD')).toBe('123.45');
  });

  it('returns an unparseable value verbatim rather than throwing', () => {
    expect(priceInputValue('not-a-number', 'USD')).toBe('not-a-number');
  });
});

describe('formatProductPrice', () => {
  it('formats through the shared money formatter', () => {
    expect(formatProductPrice('500', 'USD')).toBe('5.00 USD');
    expect(formatProductPrice('500', 'JPY')).toBe('500 JPY');
    expect(formatProductPrice('1234567', 'usd')).toBe('12345.67 USD');
  });

  it('never throws on a value the shared parser refuses', () => {
    expect(formatProductPrice('x', 'USD')).toBe('x USD');
  });

  it('never throws on a currency the shared exponent table does not list', () => {
    expect(formatProductPrice('500', 'SEK')).toBe('5.00 SEK');
  });
});
