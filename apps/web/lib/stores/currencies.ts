/**
 * Currency choices offered by the new-store form (M1 design §5.2: "native `<select>` with a short
 * list"). The API accepts any ISO 4217 alphabetic code (`currencyCodeSchema`); this list only
 * limits what the form offers in M1. Prices and settlement live with the merchant's own payment
 * provider (plan section 7); the currency is a display and pricing unit, nothing more.
 */

export interface StoreCurrency {
  /** ISO 4217 alphabetic code, uppercase. */
  code: string;
  /** English display name. */
  label: string;
}

export const STORE_CURRENCIES: readonly StoreCurrency[] = [
  { code: 'USD', label: 'US dollar' },
  { code: 'EUR', label: 'Euro' },
  { code: 'GBP', label: 'Pound sterling' },
  { code: 'KES', label: 'Kenyan shilling' },
  { code: 'NGN', label: 'Nigerian naira' },
  { code: 'ZAR', label: 'South African rand' },
  { code: 'INR', label: 'Indian rupee' },
  { code: 'JPY', label: 'Japanese yen' },
];

/** Pre-selected in the form; also the API's default when the field is omitted. */
export const DEFAULT_STORE_CURRENCY = 'USD';

export function isOfferedCurrency(code: string): boolean {
  return STORE_CURRENCIES.some((currency) => currency.code === code);
}

/** `USD` -> `USD · US dollar`; codes outside the list (older rows, API-created stores) stay bare. */
export function currencyLabel(code: string): string {
  const found = STORE_CURRENCIES.find((currency) => currency.code === code);
  return found === undefined ? code : `${found.code} · ${found.label}`;
}
