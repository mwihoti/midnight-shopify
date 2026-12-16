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
