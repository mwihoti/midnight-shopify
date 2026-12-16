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
    });

    const event = await adapter.verifyWebhook(rawBody, headers, 'acct_1');
    expect(event.state).toBe('settled');
    expect(event.received?.amountBaseUnits).toBe(10_000_000n);

    const tampered = Buffer.from(rawBody);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await expect(adapter.verifyWebhook(tampered, headers, 'acct_1')).rejects.toMatchObject({
      code: 'WEBHOOK_SIGNATURE_INVALID',
    });
  });

  it('rejects a webhook whose invoice belongs to a different account', async () => {
    const adapter = createFakeAdapter({ webhookSecret: WEBHOOK_SECRET, appEnv: 'local' });
    const invoice = await adapter.createInvoice(invoiceInput({ accountRef: 'acct_1' }), 'idem-3');
    const { rawBody, headers } = signFakeWebhookPayload(WEBHOOK_SECRET, {
      eventId: 'evt_2',
      providerInvoiceId: invoice.providerInvoiceId,
      type: 'invoice.settled',
      state: 'settled',
    });
    await expect(adapter.verifyWebhook(rawBody, headers, 'acct_2')).rejects.toMatchObject({
      code: 'WEBHOOK_SIGNATURE_INVALID',
    });
  });

  it('getInvoice reports expired once past expiresAt, created before', async () => {
    let now = new Date('2026-01-01T00:00:00Z');
    const adapter = createFakeAdapter({
      webhookSecret: WEBHOOK_SECRET,
      appEnv: 'local',
      clock: () => now,
    });
    const invoice = await adapter.createInvoice(
      invoiceInput({ expiresAt: new Date('2026-01-01T01:00:00Z') }),
      'idem-4',
    );
    const before = await adapter.getInvoice('acct_1', invoice.providerInvoiceId);
    expect(before.state).toBe('created');
    expect(before.final).toBe(false);

    now = new Date('2026-01-01T02:00:00Z');
    const after = await adapter.getInvoice('acct_1', invoice.providerInvoiceId);
    expect(after.state).toBe('expired');
    expect(after.final).toBe(true);
  });

  it('getInvoice rejects an id whose encoded account does not match', async () => {
    const adapter = createFakeAdapter({ webhookSecret: WEBHOOK_SECRET, appEnv: 'local' });
    const invoice = await adapter.createInvoice(invoiceInput({ accountRef: 'acct_1' }), 'idem-5');
    await expect(adapter.getInvoice('acct_2', invoice.providerInvoiceId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
