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
    const result = resolvePaymentAdapter('request-network', { env, db: stubDb(), account: null });
    expect(result.configured).toBe(false);
    if (!result.configured) expect(result.reason).toMatch(/no active payment account/);
  });

  it('request-network: unconfigured when settlementConfig has no payeeAddress', () => {
    const env = testEnv();
    const result = resolvePaymentAdapter('request-network', {
      env,
      db: stubDb(),
      account: account({ settlementConfig: null }),
    });
    expect(result.configured).toBe(false);
    if (!result.configured) expect(result.reason).toMatch(/payeeAddress/);
  });

  it('request-network: unconfigured when SECRET_ENCRYPTION_KEY is unset', () => {
    const env = testEnv({ SECRET_ENCRYPTION_KEY: '' });
    const result = resolvePaymentAdapter('request-network', {
      env,
      db: stubDb(),
      account: account({ settlementConfig: { payeeAddress: '0xpayee' }, secretRef: 'v1.x.y.z' }),
    });
    expect(result.configured).toBe(false);
    if (!result.configured) expect(result.reason).toMatch(/SECRET_ENCRYPTION_KEY/);
  });

  it('request-network: configured once account, settlementConfig and secret are present', () => {
    const key = '0'.repeat(64);
    const env = testEnv({ SECRET_ENCRYPTION_KEY: key });
    // Build a real sealed secret so `openSecret` succeeds during construction.
    const sealed = sealSecret('rn-webhook-secret', key);
    const result = resolvePaymentAdapter('request-network', {
      env,
      db: stubDb(),
      account: account({ settlementConfig: { payeeAddress: '0xpayee' }, secretRef: sealed }),
    });
    expect(result.configured).toBe(true);
    if (result.configured) expect(result.adapter.provider).toBe('request-network');
  });

  it('onchain-watcher: unconfigured when fewer than two RPC urls are configured', () => {
    const env = testEnv({
      ONCHAIN_WATCHER_RPC_URLS: 'https://rpc.example/one',
      ONCHAIN_WATCHER_USDC_CONTRACT_ADDRESS: `0x${'a'.repeat(40)}`,
    });
    const result = resolvePaymentAdapter('onchain-watcher', {
      env,
      db: stubDb(),
      account: account({
        provider: 'onchain-watcher',
        settlementConfig: { payeeAddress: '0xpayee' },
      }),
    });
    expect(result.configured).toBe(false);
    if (!result.configured) expect(result.reason).toMatch(/ONCHAIN_WATCHER_RPC_URLS/);
  });

  it('onchain-watcher: unconfigured when the USDC contract address is unset', () => {
    const env = testEnv({
      ONCHAIN_WATCHER_RPC_URLS: 'https://rpc.example/one,https://rpc.example/two',
      ONCHAIN_WATCHER_USDC_CONTRACT_ADDRESS: '',
    });
    const result = resolvePaymentAdapter('onchain-watcher', {
      env,
      db: stubDb(),
      account: account({
        provider: 'onchain-watcher',
        settlementConfig: { payeeAddress: '0xpayee' },
      }),
    });
    expect(result.configured).toBe(false);
    if (!result.configured) expect(result.reason).toMatch(/ONCHAIN_WATCHER_USDC_CONTRACT_ADDRESS/);
  });

  it('onchain-watcher: configured with two RPC urls and a contract address', () => {
    const env = testEnv({
      ONCHAIN_WATCHER_RPC_URLS: 'https://rpc.example/one,https://rpc.example/two',
      ONCHAIN_WATCHER_USDC_CONTRACT_ADDRESS: `0x${'a'.repeat(40)}`,
    });
    const result = resolvePaymentAdapter('onchain-watcher', {
      env,
      db: stubDb(),
      account: account({
        provider: 'onchain-watcher',
        settlementConfig: { payeeAddress: '0xpayee' },
      }),
    });
    expect(result.configured).toBe(true);
    if (result.configured) expect(result.adapter.provider).toBe('onchain-watcher');
  });

  it('coinbase and btcpay are always unconfigured (not implemented)', () => {
    const env = testEnv();
    for (const provider of ['coinbase', 'btcpay'] as const) {
      const result = resolvePaymentAdapter(provider, { env, db: stubDb(), account: null });
      expect(result.configured).toBe(false);
      if (!result.configured) expect(result.reason).toMatch(/not implemented/);
    }
  });
});
