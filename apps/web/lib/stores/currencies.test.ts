import { currencyCodeSchema } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_STORE_CURRENCY,
  STORE_CURRENCIES,
  currencyLabel,
  isOfferedCurrency,
} from './currencies';

describe('store currencies', () => {
  it('offers the short list from the design with USD first and as the default', () => {
    expect(STORE_CURRENCIES.map((c) => c.code)).toEqual([
      'USD',
      'EUR',
      'GBP',
      'KES',
      'NGN',
      'ZAR',
      'INR',
      'JPY',
    ]);
    expect(DEFAULT_STORE_CURRENCY).toBe('USD');
    expect(isOfferedCurrency(DEFAULT_STORE_CURRENCY)).toBe(true);
  });

  it('every offered code satisfies the shared ISO 4217 schema', () => {
    for (const { code } of STORE_CURRENCIES) {
      expect(currencyCodeSchema.parse(code)).toBe(code);
    }
  });

  it('labels known codes and leaves unknown ones bare', () => {
    expect(currencyLabel('KES')).toBe('KES · Kenyan shilling');
    expect(currencyLabel('CHF')).toBe('CHF');
    expect(isOfferedCurrency('CHF')).toBe(false);
  });
});
