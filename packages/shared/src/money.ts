/**
 * Integer minor-unit money (plan section 4: "integer minor units for fiat prices, integer token
 * base units or exact decimals for crypto amounts (no floating point)").
 *
 * All amounts are `bigint` minor units (cents, satoshis, USDC base units ...). Floats are rejected
 * everywhere; decimal strings are parsed exactly and refuse excess precision instead of rounding
 * silently. Explicit rounding is available via {@link roundDecimalToMinor} with a named mode.
 */
import { z } from 'zod';

export type MinorUnits = bigint;

/** Upper bound for a single amount: 10^18 minor units keeps any sum of a cart far from overflow in DBs using NUMERIC/BIGINT. */
export const MAX_MINOR_UNITS: MinorUnits = 1_000_000_000_000_000_000n;

/** Decimal exponent (number of minor-unit digits) per ISO 4217 currency / supported token. */
export const CURRENCY_EXPONENTS: Readonly<Record<string, number>> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  KES: 2,
  NGN: 2,
  ZAR: 2,
  INR: 2,
  CAD: 2,
  AUD: 2,
  CHF: 2,
  JPY: 0,
  KRW: 0,
  BHD: 3,
  KWD: 3,
  // Crypto assets used by the payment adapters (token base units).
  USDC: 6,
  BTC: 8,
  SAT: 0,
};

export function currencyExponent(currency: string): number {
  const exponent = CURRENCY_EXPONENTS[currency.toUpperCase()];
  if (exponent === undefined) {
    throw new RangeError(`unknown currency exponent for "${currency}"`);
  }
  return exponent;
}

const DIGITS = /^-?\d+$/;

/**
 * Parse an integer minor-unit amount from bigint, safe integer number or digit string.
 * Rejects floats, non-integers, NaN, negative values (unless `allowNegative`) and values above
 * {@link MAX_MINOR_UNITS}.
 */
export function parseMinorUnits(
  input: bigint | number | string,
  options: { allowNegative?: boolean } = {},
): MinorUnits {
  let value: bigint;
  if (typeof input === 'bigint') {
    value = input;
  } else if (typeof input === 'number') {
    if (!Number.isSafeInteger(input)) {
      throw new TypeError(`minor units must be a safe integer, got ${String(input)}`);
    }
    value = BigInt(input);
  } else {
    const trimmed = input.trim();
    if (!DIGITS.test(trimmed)) {
      throw new TypeError(`minor units must be an integer string, got "${input}"`);
    }
    value = BigInt(trimmed);
  }
  if (value < 0n && !options.allowNegative) {
    throw new RangeError('minor units must not be negative');
  }
  if (value > MAX_MINOR_UNITS || value < -MAX_MINOR_UNITS) {
    throw new RangeError('minor units exceed the supported maximum');
  }
  return value;
}

/** Zod schema accepting bigint | safe integer | digit string and producing a non-negative bigint. */
export const minorUnitsSchema = z
  .union([z.bigint(), z.number(), z.string()])
  .transform((value, ctx) => {
    try {
      return parseMinorUnits(value);
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        message: error instanceof Error ? error.message : 'invalid amount',
      });
      return z.NEVER;
    }
  });

export type RoundingMode = 'reject' | 'half_up' | 'half_even' | 'down' | 'up';

/**
 * Convert a decimal string (e.g. "5.00", "0.1", "12") into minor units for the given exponent.
 * Default mode `reject` throws when the input has more fractional digits than the exponent;
 * other modes round explicitly. Never uses floating point.
 */
export function decimalToMinor(
  decimal: string,
  exponent: number,
  mode: RoundingMode = 'reject',
): MinorUnits {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 18) {
    throw new RangeError('exponent must be an integer between 0 and 18');
  }
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(decimal.trim());
  if (!match) {
    throw new TypeError(`invalid decimal amount "${decimal}"`);
  }
  const negative = match[1] === '-';
  const whole = match[2] ?? '0';
  const fraction = match[3] ?? '';

  const kept = fraction.slice(0, exponent).padEnd(exponent, '0');
  const dropped = fraction.slice(exponent);
  let units = BigInt(whole + kept);

  if (dropped.length > 0 && /[1-9]/.test(dropped)) {
    switch (mode) {
      case 'reject':
        throw new RangeError(`"${decimal}" has more than ${exponent} fractional digits`);
      case 'down':
        break;
      case 'up':
        units += 1n;
        break;
      case 'half_up': {
        if (dropped.charCodeAt(0) >= 0x35 /* '5' */) {
          units += 1n;
        }
        break;
      }
      case 'half_even': {
        const first = dropped.charCodeAt(0);
        const restNonZero = /[1-9]/.test(dropped.slice(1));
        if (first > 0x35 || (first === 0x35 && (restNonZero || units % 2n === 1n))) {
          units += 1n;
        }
        break;
      }
    }
  }
  const signed = negative ? -units : units;
  return parseMinorUnits(signed, { allowNegative: true });
}

/** Alias with explicit rounding emphasis. */
export const roundDecimalToMinor = decimalToMinor;

/** Format minor units as a plain decimal string ("500" @2 -> "5.00"). */
export function minorToDecimal(amount: MinorUnits, exponent: number): string {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 18) {
    throw new RangeError('exponent must be an integer between 0 and 18');
  }
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const digits = abs.toString().padStart(exponent + 1, '0');
  const whole = digits.slice(0, digits.length - exponent);
  const fraction = digits.slice(digits.length - exponent);
  const body = exponent === 0 ? whole : `${whole}.${fraction}`;
  return negative ? `-${body}` : body;
}

/** Multiply a unit price by an integer quantity with overflow checks. */
export function multiplyMinor(unitAmount: MinorUnits, quantity: number): MinorUnits {
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw new RangeError('quantity must be a non-negative safe integer');
  }
  return parseMinorUnits(unitAmount * BigInt(quantity));
}

/** Sum amounts with overflow checks. */
export function sumMinor(amounts: Iterable<MinorUnits>): MinorUnits {
  let total = 0n;
  for (const amount of amounts) {
    total = parseMinorUnits(total + amount);
  }
  return total;
}

/**
 * Apply a basis-point rate (1 bp = 0.01 %) to an amount, rounding half-up. Useful for fees;
 * exact integer arithmetic only.
 */
export function applyBasisPoints(amount: MinorUnits, basisPoints: number): MinorUnits {
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints > 1_000_000) {
    throw new RangeError('basisPoints must be an integer between 0 and 1,000,000');
  }
  const numerator = amount * BigInt(basisPoints);
  const quotient = numerator / 10_000n;
  const remainder = numerator % 10_000n;
  return parseMinorUnits(remainder * 2n >= 10_000n ? quotient + 1n : quotient);
}

/** Money value object: amount in minor units + currency code. */
export interface Money {
  readonly amountMinor: MinorUnits;
  readonly currency: string;
}

export function money(amountMinor: bigint | number | string, currency: string): Money {
  return { amountMinor: parseMinorUnits(amountMinor), currency: currency.toUpperCase() };
}

export function formatMoney(value: Money): string {
  return `${minorToDecimal(value.amountMinor, currencyExponent(value.currency))} ${value.currency}`;
}

/** JSON-safe serialisation (bigint -> string). */
export function serializeMoney(value: Money): { amountMinor: string; currency: string } {
  return { amountMinor: value.amountMinor.toString(), currency: value.currency };
}
