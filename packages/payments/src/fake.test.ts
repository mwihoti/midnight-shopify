import { describe, expect, it } from 'vitest';

import type { InvoiceInput } from './adapter.js';
import { createFakeAdapter, signFakeWebhookPayload } from './fake.js';

const WEBHOOK_SECRET = 'test-webhook-secret';

function invoiceInput(overrides: Partial<InvoiceInput> = {}): InvoiceInput {
  return {
    accountRef: 'acct_1',
    orderId: '00000000-0000-4000-8000-000000000001',
    paymentAttemptId: '00000000-0000-4000-8000-000000000002',
    priceCurrency: 'USD',
    priceAmountMinor: 1000n,
    expected: { asset: 'USDC', network: 'base-sepolia', amountBaseUnits: 10_000_000n, decimals: 6 },
    expiresAt: new Date('2030-01-01T00:00:00Z'),
    returnUrl: 'https://example.com/return',
    cancelUrl: 'https://example.com/cancel',
    ...overrides,
  };
}

describe('createFakeAdapter', () => {
  it('refuses to construct outside local/test', () => {
    expect(() =>
      createFakeAdapter({
        webhookSecret: WEBHOOK_SECRET,
        appEnv: 'production',
        nodeEnv: 'production',
      }),
    ).toThrow(/APP_ENV=local or NODE_ENV=test/);
  });

  it('creates a deterministic, self-describing invoice', async () => {
    const adapter = createFakeAdapter({ webhookSecret: WEBHOOK_SECRET, appEnv: 'local' });
    const invoice = await adapter.createInvoice(invoiceInput(), 'idem-1');
    expect(invoice.provider).toBe('fake');
    expect(invoice.state).toBe('created');
    expect(invoice.providerInvoiceId).toMatch(/^fake_/);
    expect(invoice.payInstructions?.['mode']).toBe('simulation');
  });

  it('verifies a correctly signed webhook and rejects a tampered one', async () => {
    const adapter = createFakeAdapter({ webhookSecret: WEBHOOK_SECRET, appEnv: 'local' });
    const invoice = await adapter.createInvoice(invoiceInput(), 'idem-2');

    const { rawBody, headers } = signFakeWebhookPayload(WEBHOOK_SECRET, {
      eventId: 'evt_1',
      providerInvoiceId: invoice.providerInvoiceId,
      type: 'invoice.settled',
      state: 'settled',
      received: {
        asset: 'USDC',
        network: 'base-sepolia',
        amountBaseUnits: 10_000_000n,
        decimals: 6,
      },
