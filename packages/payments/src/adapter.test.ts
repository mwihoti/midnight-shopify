import { describe, expect, it } from 'vitest';

import {
  IMPLEMENTED_PAYMENT_PROVIDERS,
  PAYMENT_ADAPTER_IMPLEMENTATION_STATUS,
  type Invoice,
  type PaymentAdapter,
  type PaymentProviderId,
} from './adapter.js';

describe('payments package scaffold', () => {
  it('labels every provider as either planned or implemented (M3: four implemented, two planned)', () => {
    for (const status of Object.values(PAYMENT_ADAPTER_IMPLEMENTATION_STATUS)) {
      expect(status).toMatch(/^(planned|implemented)\b/);
    }
    expect([...IMPLEMENTED_PAYMENT_PROVIDERS].sort()).toEqual<PaymentProviderId[]>(
      ['fake', 'hushh', 'onchain-watcher', 'request-network'].sort() as PaymentProviderId[],
    );
    expect(PAYMENT_ADAPTER_IMPLEMENTATION_STATUS.hushh).toContain('@veilcommerce/payments-hushh');
    expect(PAYMENT_ADAPTER_IMPLEMENTATION_STATUS.hushh).toContain('no webhooks');
    // coinbase is parked (ADR-0007 decision 4), btcpay is still P1 future work.
    expect(PAYMENT_ADAPTER_IMPLEMENTATION_STATUS.coinbase).toMatch(/planned.*parked/);
    expect(PAYMENT_ADAPTER_IMPLEMENTATION_STATUS.btcpay).toMatch(/^planned/);
  });

  it('type-checks a structural PaymentAdapter stub', () => {
    const stub: PaymentAdapter = {
      provider: 'fake',
      isSimulation: true,
      createInvoice: () => Promise.reject(new Error('not implemented (M3)')),
      verifyWebhook: () => Promise.reject(new Error('not implemented (M3)')),
      getInvoice: () => Promise.reject(new Error('not implemented (M3)')),
    };
    expect(stub.isSimulation).toBe(true);
  });

  it('allows an Invoice with buyer instructions and caller-persisted provider data (hushh shape)', () => {
    const invoice: Invoice = {
      provider: 'hushh',
      accountRef: 'acct_1',
      providerInvoiceId: 'hushh1:00ab:1000000:1900000000',
      paymentAttemptId: '00000000-0000-4000-8000-000000000000',
      expected: {
        asset: 'NIGHT',
        network: 'midnight-undeployed',
        amountBaseUnits: 1_000_000n,
        decimals: 6,
      },
      expiresAt: new Date('2030-01-01T00:00:00Z'),
      payTo: {
        address: 'demo.night',
        asset: 'NIGHT',
        network: 'midnight-undeployed',
        amountBaseUnits: 1_000_000n,
      },
      state: 'created',
      createdAt: new Date('2029-12-31T23:30:00Z'),
      payInstructions: { networkId: 'undeployed', amountBaseUnits: '1000000' },
      providerData: { rhoHex: '00', merchantTipPk: '01' },
    };
    expect(invoice.payInstructions?.['networkId']).toBe('undeployed');
    expect(invoice.providerData?.['rhoHex']).toBe('00');
    // Both fields are optional: hosted-checkout invoices omit them.
    const hosted: Invoice = {
      ...invoice,
      provider: 'fake',
      payInstructions: undefined,
      providerData: undefined,
    };
    expect(hosted.payInstructions).toBeUndefined();
  });
});
