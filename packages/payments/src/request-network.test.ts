import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type { InvoiceInput } from './adapter.js';
import {
  REQUEST_NETWORK_SEPOLIA_NETWORK,
  createRequestNetworkAdapter,
  type RequestNetworkTransport,
} from './request-network.js';

const WEBHOOK_SECRET = 'rn-secret';
const ACCOUNT_REF = 'client_123';

function invoiceInput(overrides: Partial<InvoiceInput> = {}): InvoiceInput {
  return {
    accountRef: ACCOUNT_REF,
    orderId: '00000000-0000-4000-8000-000000000001',
    paymentAttemptId: '00000000-0000-4000-8000-000000000002',
    priceCurrency: 'USD',
    priceAmountMinor: 1000n,
    expected: {
      asset: 'USDC',
      network: REQUEST_NETWORK_SEPOLIA_NETWORK,
      amountBaseUnits: 10_000_000n,
      decimals: 6,
    },
    expiresAt: new Date('2030-01-01T00:00:00Z'),
    returnUrl: 'https://example.com/return',
    cancelUrl: 'https://example.com/cancel',
    ...overrides,
  };
}

function stubTransport(overrides: Partial<RequestNetworkTransport> = {}): RequestNetworkTransport {
  return {
    createPaymentRequest: async () => ({
      requestId: 'req_1',
      payLink: 'https://pay.example/req_1',
    }),
    getPaymentRequest: async () => ({
      status: 'pending',
      requestedAmount: '10000000',
      amountPaid: '0',
      token: 'USDC',
      decimals: 6,
      expiresAt: '2030-01-01T00:00:00Z',
    }),
    ...overrides,
  };
}

function sign(body: Buffer): string {
  return createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');
}

describe('createRequestNetworkAdapter', () => {
  it('refuses a non-Sepolia chainId at construction', () => {
    expect(() =>
      createRequestNetworkAdapter({
        accountRef: ACCOUNT_REF,
        payeeAddress: '0xpayee',
        webhookSecret: WEBHOOK_SECRET,
        chainId: 1,
        transport: stubTransport(),
      }),
    ).toThrow(/Sepolia/);
  });

  it('creates an invoice via the transport and carries the hosted link + fee', async () => {
    const adapter = createRequestNetworkAdapter({
      accountRef: ACCOUNT_REF,
      payeeAddress: '0xpayee',
      webhookSecret: WEBHOOK_SECRET,
      transport: stubTransport({
        createPaymentRequest: async () => ({
          requestId: 'req_42',
          payLink: 'https://pay.example/req_42',
          protocolFee: '0.009',
        }),
      }),
    });
    const invoice = await adapter.createInvoice(invoiceInput(), 'idem-1');
    expect(invoice.providerInvoiceId).toBe('req_42');
    expect(invoice.hostedUrl).toBe('https://pay.example/req_42');
    expect(invoice.providerData?.['protocolFee']).toBe('0.009');
  });

  it('rejects a non-USDC expected asset', async () => {
    const adapter = createRequestNetworkAdapter({
      accountRef: ACCOUNT_REF,
      payeeAddress: '0xpayee',
      webhookSecret: WEBHOOK_SECRET,
      transport: stubTransport(),
    });
    await expect(
      adapter.createInvoice(
        invoiceInput({
          expected: {
            asset: 'BTC',
            network: REQUEST_NETWORK_SEPOLIA_NETWORK,
            amountBaseUnits: 1n,
            decimals: 8,
          },
        }),
        'idem-2',
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('maps payment.confirmed to settled and requires the delivery + signature headers', async () => {
    const adapter = createRequestNetworkAdapter({
      accountRef: ACCOUNT_REF,
      payeeAddress: '0xpayee',
      webhookSecret: WEBHOOK_SECRET,
      transport: stubTransport(),
    });
    const body = Buffer.from(
      JSON.stringify({
        requestId: 'req_1',
        event: 'payment.confirmed',
        status: 'confirmed',
        amountPaid: '10000000',
        occurredAt: '2026-01-01T00:00:00Z',
      }),
      'utf8',
    );
    const event = await adapter.verifyWebhook(
      body,
      { 'x-request-network-signature': sign(body), 'x-request-network-delivery': 'dlv_1' },
      ACCOUNT_REF,
    );
    expect(event.state).toBe('settled');
    expect(event.eventId).toBe('dlv_1');

    await expect(
      adapter.verifyWebhook(body, { 'x-request-network-signature': sign(body) }, ACCOUNT_REF),
    ).rejects.toMatchObject({ code: 'WEBHOOK_SIGNATURE_INVALID' });
  });

  it('maps partially_paid to exception, never to settled', async () => {
    const adapter = createRequestNetworkAdapter({
      accountRef: ACCOUNT_REF,
      payeeAddress: '0xpayee',
      webhookSecret: WEBHOOK_SECRET,
      transport: stubTransport(),
    });
    const body = Buffer.from(
      JSON.stringify({
        requestId: 'req_1',
        event: 'payment.partially_paid',
        status: 'partially_paid',
        amountPaid: '5000000',
        occurredAt: '2026-01-01T00:00:00Z',
      }),
      'utf8',
    );
    const event = await adapter.verifyWebhook(
      body,
      { 'x-request-network-signature': sign(body), 'x-request-network-delivery': 'dlv_2' },
      ACCOUNT_REF,
    );
    expect(event.state).toBe('exception');
  });

  it('getInvoice reports final only for confirmed/expired/cancelled', async () => {
    const adapter = createRequestNetworkAdapter({
      accountRef: ACCOUNT_REF,
      payeeAddress: '0xpayee',
      webhookSecret: WEBHOOK_SECRET,
      transport: stubTransport({
        getPaymentRequest: async () => ({
          status: 'confirmed',
          requestedAmount: '10000000',
          amountPaid: '10000000',
          token: 'USDC',
          decimals: 6,
          expiresAt: '2030-01-01T00:00:00Z',
        }),
      }),
    });
    const status = await adapter.getInvoice(ACCOUNT_REF, 'req_1');
    expect(status.state).toBe('settled');
    expect(status.final).toBe(true);
  });
});
