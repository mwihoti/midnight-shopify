// Exact bigint quote: order price (integer minor units of a fiat currency) -> NIGHT base units.
//
// The merchant configures a rate "NIGHT per 1.00 of the pricing currency" as a decimal string (NIGHT on
// the test networks has no market price; the rate is a merchant setting, not an oracle). Everything is
// integer arithmetic, rounded UP to the base unit so the merchant never receives less than the price.
import { AppError, currencyExponent } from '@veilcommerce/shared';

import { NIGHT_DECIMALS, UINT64_MAX } from '../common/encoding.js';

export interface QuoteNightInput {
  /** Order price in minor units of `priceCurrency` (e.g. cents). Must be positive. */
  readonly priceAmountMinor: bigint;
  /** ISO 4217 code; used to look up the minor-unit exponent when `minorUnitsPerCurrency` is absent. */
  readonly priceCurrency: string;
  /** Explicit exponent (2 for USD/EUR, 0 for JPY, 3 for KWD). Overrides the shared currency table. */
  readonly minorUnitsPerCurrency?: number | undefined;
  /** NIGHT per 1.00 of `priceCurrency`, canonical decimal string: digits, optional '.', digits. */
  readonly nightPerCurrencyUnit: string;
}

export interface NightQuote {
  /** NIGHT base units (6 dp) the buyer must deposit; 1 .. 2^64-1. */
  readonly amountBaseUnits: bigint;
  /** True when rounding up changed the exact result. */
  readonly rounded: boolean;
}

/** Canonical decimal: no sign, no exponent, no whitespace, no leading '.' or trailing '.', max 18 dp. */
const DECIMAL_RE = /^(\d{1,24})(?:\.(\d{1,18}))?$/;

export interface ParsedDecimal {
  /** value = numerator / 10^scale */
  readonly numerator: bigint;
  readonly scale: number;
}

export function parseDecimalRate(rate: string): ParsedDecimal {
  const m = DECIMAL_RE.exec(rate);
  if (!m) {
    throw new AppError('VALIDATION_FAILED', 'nightPerCurrencyUnit must be a plain decimal string', {
      details: { field: 'nightPerCurrencyUnit' },
    });
  }
  const whole = m[1]!;
  const fraction = m[2] ?? '';
  const numerator = BigInt(whole + fraction);
  if (numerator === 0n) {
    throw new AppError('VALIDATION_FAILED', 'nightPerCurrencyUnit must be positive', {
      details: { field: 'nightPerCurrencyUnit' },
    });
  }
  return { numerator, scale: fraction.length };
}

function pow10(n: number): bigint {
  return 10n ** BigInt(n);
}

/** ceil(a / b) for positive a, b. */
function ceilDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b === 0n ? q : q + 1n;
}

/**
 * amountBaseUnits = ceil( priceMinor / 10^exp * rate * 10^6 ), exactly.
 * Throws AppError(VALIDATION_FAILED) on bad inputs and AppError(UNPROCESSABLE) when the result exceeds Uint<64>.
 */
export function quoteNight(input: QuoteNightInput): NightQuote {
  if (typeof input.priceAmountMinor !== 'bigint' || input.priceAmountMinor <= 0n) {
    throw new AppError('VALIDATION_FAILED', 'priceAmountMinor must be a positive bigint', {
      details: { field: 'priceAmountMinor' },
    });
  }
  const exponent = input.minorUnitsPerCurrency ?? safeCurrencyExponent(input.priceCurrency);
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 18) {
    throw new AppError('VALIDATION_FAILED', 'minorUnitsPerCurrency must be an integer 0..18', {
      details: { field: 'minorUnitsPerCurrency' },
    });
  }
  const rate = parseDecimalRate(input.nightPerCurrencyUnit);
  const numerator = input.priceAmountMinor * rate.numerator * pow10(NIGHT_DECIMALS);
  const denominator = pow10(exponent + rate.scale);
  const amountBaseUnits = ceilDiv(numerator, denominator);
  if (amountBaseUnits > UINT64_MAX) {
    throw new AppError('UNPROCESSABLE', 'quoted NIGHT amount exceeds the vault Uint<64> limit', {
      details: { field: 'amountBaseUnits' },
    });
  }
  return { amountBaseUnits, rounded: numerator % denominator !== 0n };
}

function safeCurrencyExponent(currency: string): number {
  try {
    return currencyExponent(currency);
  } catch (cause) {
    throw new AppError('VALIDATION_FAILED', 'unknown pricing currency', {
      details: { field: 'priceCurrency' },
      cause,
    });
  }
}
