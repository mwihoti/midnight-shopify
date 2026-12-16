import { describe, expect, it } from 'vitest';

import type { InvoiceInput } from './adapter.js';
import {
  ONCHAIN_WATCHER_BASE_SEPOLIA_NETWORK,
  createOnchainWatcherAdapter,
  type OnchainTransferObservation,
  type OnchainWatcherRpcSource,
} from './onchain-watcher.js';

const ACCOUNT_REF = 'acct_1';

function invoiceInput(overrides: Partial<InvoiceInput> = {}): InvoiceInput {
  return {
    accountRef: ACCOUNT_REF,
    orderId: '00000000-0000-4000-8000-000000000001',
    paymentAttemptId: '00000000-0000-4000-8000-000000000002',
    priceCurrency: 'USD',
    priceAmountMinor: 1000n,
    expected: {
      asset: 'USDC',
      network: ONCHAIN_WATCHER_BASE_SEPOLIA_NETWORK,
      amountBaseUnits: 10_000_000n,
      decimals: 6,
    },
    expiresAt: new Date('2030-01-01T00:00:00Z'),
    returnUrl: 'https://example.com/return',
    cancelUrl: 'https://example.com/cancel',
    ...overrides,
  };
}

function source(
  label: string,
  observation: OnchainTransferObservation | null,
): OnchainWatcherRpcSource {
  return { label, findExactTransfer: async () => observation };
}

describe('createOnchainWatcherAdapter', () => {
  it('refuses fewer than two RPC sources', () => {
    expect(() =>
      createOnchainWatcherAdapter({
        accountRef: ACCOUNT_REF,
        payeeAddress: '0xpayee',
        rpcSources: [source('a', null)],
      }),
    ).toThrow(/two independent/);
  });

  it('salts the requested amount and returns it as payTo/expected', async () => {
    const adapter = createOnchainWatcherAdapter({
      accountRef: ACCOUNT_REF,
      payeeAddress: '0xpayee',
      rpcSources: [source('a', null), source('b', null)],
      randomSaltBaseUnits: () => 7,
    });
    const invoice = await adapter.createInvoice(invoiceInput(), 'idem-1');
    expect(invoice.expected.amountBaseUnits).toBe(10_000_007n);
    expect(invoice.payTo?.amountBaseUnits).toBe(10_000_007n);
    expect(invoice.payTo?.address).toBe('0xpayee');
  });

  it('always rejects verifyWebhook: no provider webhooks exist', async () => {
    const adapter = createOnchainWatcherAdapter({
      accountRef: ACCOUNT_REF,
      payeeAddress: '0xpayee',
      rpcSources: [source('a', null), source('b', null)],
    });
    await expect(adapter.verifyWebhook(new Uint8Array(), {}, ACCOUNT_REF)).rejects.toMatchObject({
      code: 'PAYMENT_WEBHOOKS_UNSUPPORTED',
    });
  });

  it('getInvoice stays pending when only ONE of two sources sees the transfer', async () => {
    const observation: OnchainTransferObservation = {
      txHash: '0xabc',
      confirmations: 5,
      occurredAt: new Date('2026-01-01T00:05:00Z'),
    };
    const adapter = createOnchainWatcherAdapter({
      accountRef: ACCOUNT_REF,
      payeeAddress: '0xpayee',
      rpcSources: [source('a', observation), source('b', null)],
      randomSaltBaseUnits: () => 0,
      clock: () => new Date('2026-01-01T00:10:00Z'),
    });
    const invoice = await adapter.createInvoice(
      invoiceInput({ expiresAt: new Date('2027-01-01T00:00:00Z') }),
      'idem-2',
    );
    const status = await adapter.getInvoice(ACCOUNT_REF, invoice.providerInvoiceId);
    expect(status.state).toBe('pending');
    expect(status.final).toBe(false);
  });

  it('getInvoice settles once two sources agree and confirmations clear the threshold', async () => {
    const observation: OnchainTransferObservation = {
      txHash: '0xabc',
      confirmations: 3,
      occurredAt: new Date('2026-01-01T00:05:00Z'),
    };
    const adapter = createOnchainWatcherAdapter({
      accountRef: ACCOUNT_REF,
      payeeAddress: '0xpayee',
      rpcSources: [source('a', observation), source('b', observation)],
      confirmations: 2,
      randomSaltBaseUnits: () => 0,
      clock: () => new Date('2026-01-01T00:10:00Z'),
    });
    const invoice = await adapter.createInvoice(
      invoiceInput({ expiresAt: new Date('2027-01-01T00:00:00Z') }),
      'idem-3',
    );
    const status = await adapter.getInvoice(ACCOUNT_REF, invoice.providerInvoiceId);
    expect(status.state).toBe('settled');
    expect(status.final).toBe(true);
    expect(status.settlementRefs).toEqual(['0xabc']);
  });

  it('getInvoice reports expired once past expiresAt with nothing observed', async () => {
    let now = new Date('2026-01-01T00:00:00Z');
    const adapter = createOnchainWatcherAdapter({
      accountRef: ACCOUNT_REF,
      payeeAddress: '0xpayee',
      rpcSources: [source('a', null), source('b', null)],
      randomSaltBaseUnits: () => 0,
      clock: () => now,
    });
    const invoice = await adapter.createInvoice(
      invoiceInput({ expiresAt: new Date('2026-01-01T01:00:00Z') }),
      'idem-4',
    );
    now = new Date('2026-01-01T02:00:00Z');
    const status = await adapter.getInvoice(ACCOUNT_REF, invoice.providerInvoiceId);
    expect(status.state).toBe('expired');
    expect(status.final).toBe(true);
  });
});
