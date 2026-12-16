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
