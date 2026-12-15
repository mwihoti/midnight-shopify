/**
 * Product price conversion and display (M2 design §6, §8.1).
 *
 * Money is integer minor units end to end (plan §4: no floating point). A merchant types a decimal
 * (`5.00`), but `minorUnitsSchema` — which is what `createProductBodySchema.priceMinor` is —
 * REJECTS `'5.00'` outright rather than rounding it. The conversion is therefore explicit here:
 * `decimalToMinor(value, exponent)` in the default `'reject'` rounding mode, so excess precision is
 * a field error the merchant can see instead of money silently lost. On the wire `priceMinor` is a
 * decimal STRING, because the column is a `bigint` and `JSON.stringify` throws on one.
 *
 * The store currency is fixed at creation and the API accepts any ISO 4217 code, while
 * `CURRENCY_EXPONENTS` in `@veilcommerce/shared` lists only the ones the project has met —
 * `currencyExponent` THROWS for anything else. A store priced in, say, `SEK` must still be
 * editable, so {@link priceExponent} falls back to two decimals, which is the ISO 4217 default for
 * all but a handful of currencies, and the form states the number of decimals it is applying.
 *
 * Pure; unit tested in `price.test.ts`.
 */
import {
  currencyExponent,
  decimalToMinor,
  minorToDecimal,
  parseMinorUnits,
} from '@veilcommerce/shared';

export const PRICE_FIELD = 'price';

/** Used when `CURRENCY_EXPONENTS` has no entry for the store's currency. */
export const DEFAULT_PRICE_EXPONENT = 2;

export const PRICE_REQUIRED_MESSAGE = 'Enter a price, for example 9.99. Use 0 for a free product.';
export const PRICE_INVALID_MESSAGE = 'Use digits and at most one decimal point, for example 9.99.';

/** Minor-unit digits for a currency code, falling back for one the shared table does not list. */
export function priceExponent(currency: string): number {
  try {
    return currencyExponent(currency);
  } catch {
    return DEFAULT_PRICE_EXPONENT;
  }
}

export type PriceConversion = { ok: true; priceMinor: string } | { ok: false; message: string };

/** `500` for a zero-exponent currency, `5.00` otherwise — the example shown in a field error. */
function exampleFor(exponent: number): string {
  return exponent === 0 ? '500' : `5${'.'.padEnd(exponent + 1, '0')}`;
}

/**
 * A merchant's decimal input -> the `priceMinor` string the API takes.
 *
 * `''` is "no price given" rather than zero: a product with no price is almost always a mistake,
 * and `0` has to be typed on purpose. Excess precision is refused with the number of decimals the
 * currency actually has, never rounded.
 */
export function toPriceMinor(raw: string, currency: string): PriceConversion {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: false, message: PRICE_REQUIRED_MESSAGE };
  if (trimmed.startsWith('-')) {
    return { ok: false, message: 'A price cannot be negative.' };
  }
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    return { ok: false, message: PRICE_INVALID_MESSAGE };
  }

  const exponent = priceExponent(currency);
  const fraction = trimmed.split('.')[1] ?? '';
  if (fraction.length > exponent) {
    return {
      ok: false,
      message:
        exponent === 0
          ? `${currency.toUpperCase()} prices have no decimals: use a whole number such as ${exampleFor(exponent)}.`
          : `${currency.toUpperCase()} prices have at most ${exponent} decimals, for example ${exampleFor(exponent)}.`,
    };
  }

  try {
    return { ok: true, priceMinor: decimalToMinor(trimmed, exponent).toString() };
  } catch {
    // `decimalToMinor` also refuses an amount above MAX_MINOR_UNITS (10^18).
    return { ok: false, message: 'That price is too large.' };
  }
}

/**
 * `priceMinor` from a DTO -> the decimal an `<input>` should show (`'500'` @USD -> `'5.00'`). An
 * unparseable value (never expected from the API) is returned verbatim rather than thrown on, so a
 * form can still render.
 */
export function priceInputValue(priceMinor: string, currency: string): string {
  try {
    return minorToDecimal(parseMinorUnits(priceMinor), priceExponent(currency));
  } catch {
    return priceMinor;
  }
}

/**
 * Display price: `'500'` + `'USD'` -> `'5.00 USD'`. Identical in shape to `formatMoney` from
 * `@veilcommerce/shared` and built from the same `minorToDecimal`, but tolerant of a currency the
 * shared exponent table does not list (where `formatMoney` would throw mid-render). A value the
 * shared parser refuses is shown as `<raw> <CURRENCY>` rather than crashing a list of otherwise
 * valid rows.
 */
export function formatProductPrice(priceMinor: string, currency: string): string {
  const code = currency.toUpperCase();
  try {
    return `${minorToDecimal(parseMinorUnits(priceMinor), priceExponent(currency))} ${code}`;
  } catch {
    return `${priceMinor} ${code}`;
  }
}
