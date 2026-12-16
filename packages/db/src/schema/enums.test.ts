import { PAYMENT_PROVIDER_IDS } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import { PAYMENT_PROVIDER_KINDS } from './enums.js';

/**
 * `@veilcommerce/config`'s `PAYMENT_PROVIDERS` is a deliberate literal duplicate of
 * `PAYMENT_PROVIDER_IDS` (config has no workspace dependencies by design, so it cannot import
 * shared). `@veilcommerce/db` depends on both config and shared, so this is the one place that
 * can assert the two stay equal without either package importing the other.
 */
describe('PAYMENT_PROVIDER_KINDS / PAYMENT_PROVIDERS cross-check', () => {
  it('db re-exports exactly the shared provider id list', () => {
    expect(PAYMENT_PROVIDER_KINDS).toEqual(PAYMENT_PROVIDER_IDS);
  });

  it("config's independent copy matches the shared source of truth", async () => {
    const { PAYMENT_PROVIDERS } = await import('@veilcommerce/config');
    expect([...PAYMENT_PROVIDERS].sort()).toEqual([...PAYMENT_PROVIDER_IDS].sort());
  });
});
