import { describe, expect, it } from 'vitest';

import {
  CHECKOUT_PROVIDER_IDS,
  checkoutBodySchema,
  checkoutProviderIdSchema,
  createPaymentAccountBodySchema,
  hushhSettlementConfigSchema,
  PAYMENT_PROVIDER_IDS,
  paymentProviderIdSchema,
  requestNetworkSettlementConfigSchema,
  updatePaymentAccountBodySchema,
} from './payments.js';

const VALID_CHECKOUT = {
  storeSlug: 'my-store',
  lines: [{ productSlug: 'a-pdf', quantity: 1 }],
  customerEmail: 'buyer@example.com',
  idempotencyKey: 'checkout-12345',
  provider: 'fake',
  returnUrl: 'https://example.com/return',
  cancelUrl: 'https://example.com/cancel',
};

describe('PAYMENT_PROVIDER_IDS duplication', () => {
  // Pinned equal to packages/db/src/schema/enums.ts PAYMENT_PROVIDER_KINDS and
  // packages/payments/src/adapter.ts PaymentProviderId by packages/db/src/index.test.ts and
  // packages/payments/src/adapter.test.ts respectively; this file only checks internal consistency.
  it('CHECKOUT_PROVIDER_IDS is a subset of PAYMENT_PROVIDER_IDS', () => {
    for (const id of CHECKOUT_PROVIDER_IDS) {
      expect(PAYMENT_PROVIDER_IDS as readonly string[]).toContain(id);
    }
  });

  it('accepts every declared provider id', () => {
    for (const id of PAYMENT_PROVIDER_IDS) {
      expect(paymentProviderIdSchema.parse(id)).toBe(id);
    }
  });

  it('rejects an unknown provider id', () => {
    expect(() => paymentProviderIdSchema.parse('stripe')).toThrow();
    expect(() => checkoutProviderIdSchema.parse('coinbase')).toThrow(); // parked, not checkout-selectable
  });
