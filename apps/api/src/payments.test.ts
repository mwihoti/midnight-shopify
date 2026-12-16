import { sealSecret } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  paymentAdapterUnavailable,
  requirePaymentAdapter,
  resolvePaymentAdapter,
} from './payments.js';
import { stubDb, testEnv } from './test-env.js';

import type { PaymentAccountRow } from '@veilcommerce/db';

function account(overrides: Partial<PaymentAccountRow> = {}): PaymentAccountRow {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    storeId: '00000000-0000-4000-8000-000000000002',
    provider: 'request-network',
    externalAccountRef: 'client_123',
    status: 'active',
    secretRef: null,
    settlementConfig: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('resolvePaymentAdapter', () => {
  it('fake: unconfigured when PAYMENT_WEBHOOK_SECRET is unset', () => {
    const env = testEnv({ PAYMENT_WEBHOOK_SECRET: '' });
    const result = resolvePaymentAdapter('fake', { env, db: stubDb(), account: null });
    expect(result.configured).toBe(false);
    if (!result.configured) {
      expect(result.reason).toMatch(/PAYMENT_WEBHOOK_SECRET/);
      expect(() => requirePaymentAdapter(result)).toThrow(/PAYMENT_WEBHOOK_SECRET/);
      expect(paymentAdapterUnavailable(result).code).toBe('UPSTREAM_UNAVAILABLE');
    }
  });

  it('fake: configured once PAYMENT_WEBHOOK_SECRET and a sandbox APP_ENV are present', () => {
    const env = testEnv({ PAYMENT_WEBHOOK_SECRET: 'a-secret', APP_ENV: 'local' });
    const result = resolvePaymentAdapter('fake', { env, db: stubDb(), account: null });
    expect(result.configured).toBe(true);
    if (result.configured) {
      expect(result.adapter.provider).toBe('fake');
      expect(result.adapter.isSimulation).toBe(true);
    }
  });

  it('request-network: unconfigured with no payment account', () => {
    const env = testEnv();
