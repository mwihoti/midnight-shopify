import { EnvValidationError, ProductionMoneyGuardError } from '@veilcommerce/config';
import { describe, expect, it } from 'vitest';

import {
  assertIssuerNotMainnet,
  isLoopbackHost,
  isPlaceholderToken,
  IssuerMainnetRefusedError,
  issuerSecretRefSchema,
  loadIssuerEnv,
  looksLikeRawSecret,
  redactKeyRef,
} from './env.js';

/** Placeholder values mirroring .env.example; none are real secrets. */
const BASE_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  APP_ENV: 'local',
  APP_BASE_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgres://veilcommerce:veilcommerce@localhost:5432/veilcommerce',
  REDIS_URL: 'redis://localhost:6379',
  SUPABASE_URL: 'http://localhost:54321',
  SUPABASE_ANON_KEY: 'sb_publishable_PLACEHOLDER',
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_PLACEHOLDER',
  R2_ENDPOINT: 'https://ACCOUNT_ID.r2.cloudflarestorage.com',
  R2_BUCKET: 'veilcommerce-assets-test',
  R2_ACCESS_KEY_ID: 'PLACEHOLDER',
  R2_SECRET_ACCESS_KEY: 'PLACEHOLDER',
  PAYMENT_PROVIDER: 'fake',
  PAYMENT_API_KEY: 'PLACEHOLDER',
  PAYMENT_WEBHOOK_SECRET: 'PLACEHOLDER',
  EMAIL_API_KEY: 'PLACEHOLDER',
  MIDNIGHT_NETWORK_ID: 'undeployed',
  MIDNIGHT_NODE_URL: 'http://localhost:9944',
  MIDNIGHT_INDEXER_URL: 'http://localhost:8088/api/v1/graphql',
  MIDNIGHT_INDEXER_WS_URL: 'ws://localhost:8088/api/v1/graphql/ws',
  MIDNIGHT_PROOF_SERVER_URL: 'http://localhost:6300',
  MIDNIGHT_CONTRACT_ADDRESS: '',
  ISSUER_SECRET_REF: 'local-dev://issuer-key-placeholder',
};

describe('loadIssuerEnv', () => {
  it('accepts the .env.example-style configuration and defaults to loopback', () => {
    const env = loadIssuerEnv(BASE_ENV);
    expect(env.ISSUER_BIND_HOST).toBe('127.0.0.1');
    expect(env.ISSUER_INTERNAL_TOKEN).toBeUndefined();
    expect(env.ISSUER_SECRET_REF).toBe('local-dev://issuer-key-placeholder');
    expect(env.MIDNIGHT_NETWORK_ID).toBe('undeployed');
  });

  it('accepts a long internal token and rejects a short one', () => {
    const token = 'x'.repeat(32);
    expect(loadIssuerEnv({ ...BASE_ENV, ISSUER_INTERNAL_TOKEN: token }).ISSUER_INTERNAL_TOKEN).toBe(
      token,
    );
    expect(loadIssuerEnv({ ...BASE_ENV, ISSUER_INTERNAL_TOKEN: '' }).ISSUER_INTERNAL_TOKEN).toBe(
      undefined,
    );
    expect(() => loadIssuerEnv({ ...BASE_ENV, ISSUER_INTERNAL_TOKEN: 'short' })).toThrow(
      EnvValidationError,
    );
  });

  it('rejects template placeholders even when they are long enough', () => {
    for (const bad of [
      'PLACEHOLDER_CHANGE_ME_min_32_chars_0123456789',
      'change-me-change-me-change-me-change-me-change-me',
      'example-token-example-token-example-token-example',
      'x'.repeat(20) + 'ChangeMe' + 'x'.repeat(20),
    ]) {
      expect(() => loadIssuerEnv({ ...BASE_ENV, ISSUER_INTERNAL_TOKEN: bad }), bad).toThrow(
        /template placeholder/,
      );
      expect(isPlaceholderToken(bad), bad).toBe(true);
    }
    expect(isPlaceholderToken('test-internal-token-0123456789abcdef0123456789')).toBe(false);
  });

  it('refuses mainnet twice: the shared guard first, then the issuer itself', () => {
    // The shared guard in packages/config refuses mainnet unconditionally (local or armed production).
    expect(() => loadIssuerEnv({ ...BASE_ENV, MIDNIGHT_NETWORK_ID: 'mainnet' })).toThrow(
      ProductionMoneyGuardError,
    );
    expect(() =>
      loadIssuerEnv({
        ...BASE_ENV,
        MIDNIGHT_NETWORK_ID: 'mainnet',
        APP_ENV: 'production',
        ALLOW_PRODUCTION_PAYMENTS: 'true',
        PAYMENT_PROVIDER: 'coinbase',
      }),
    ).toThrow(ProductionMoneyGuardError);
    // Belt and braces: even with the shared guard skipped the issuer still refuses on its own.
    expect(() =>
      loadIssuerEnv({ ...BASE_ENV, MIDNIGHT_NETWORK_ID: 'mainnet' }, { skipMoneyGuard: true }),
    ).toThrow(IssuerMainnetRefusedError);
  });

  it('refuses endpoints whose host names a mainnet', () => {
    expect(() =>
      assertIssuerNotMainnet({
        MIDNIGHT_NETWORK_ID: 'preprod',
        MIDNIGHT_INDEXER_URL: 'https://indexer.mainnet.midnight.example/api',
      }),
    ).toThrow(IssuerMainnetRefusedError);
    expect(() =>
      assertIssuerNotMainnet({
        MIDNIGHT_NETWORK_ID: 'preprod',
        MIDNIGHT_INDEXER_URL: 'https://indexer.preprod.midnight.example/api',
      }),
    ).not.toThrow();
  });

  it('refuses raw key material in ISSUER_SECRET_REF', () => {
    const hex = 'a'.repeat(64);
    const mnemonic = Array.from({ length: 12 }, () => 'word').join(' ');
    for (const bad of [
      hex,
      `0x${hex}`,
      `hex://${hex}`,
      `raw://whatever`,
      `seed://anything`,
      mnemonic,
      'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5YWJjZGVmZ2hpams=',
      'just-a-name-without-a-scheme',
      '',
    ]) {
      expect(() => loadIssuerEnv({ ...BASE_ENV, ISSUER_SECRET_REF: bad }), bad).toThrow(
        EnvValidationError,
      );
    }
    expect(looksLikeRawSecret(mnemonic)).toContain('mnemonic');
    expect(looksLikeRawSecret(hex)).toContain('hex');
  });

  it('accepts common secret-storage reference shapes', () => {
    for (const good of [
      'vault://secret/veilcommerce/issuer/preprod',
      'local-dev://issuer-key-placeholder',
      'awskms://alias/veilcommerce-issuer',
      'arn:aws:kms:eu-west-1:123456789012:key/00000000-0000-0000-0000-000000000000',
      'arn:aws:secretsmanager:eu-west-1:123456789012:secret:issuer-abc123',
      'projects/my-project/secrets/issuer-key/versions/latest',
      'azure-kv://my-vault.vault.azure.net/keys/issuer',
    ]) {
      expect(issuerSecretRefSchema.safeParse(good).success, good).toBe(true);
    }
  });
});

describe('chain-mode issuer settings', () => {
  it('accepts a wallet seed reference and a compliant private-state password', () => {
    const env = loadIssuerEnv({
      ...BASE_ENV,
      MIDNIGHT_WALLET_SEED_REF: 'local-dev://issuer-wallet-placeholder',
      MIDNIGHT_PRIVATE_STATE_PASSWORD: 'Chain-0123456789ab!Aa',
    });
    expect(env.MIDNIGHT_WALLET_SEED_REF).toBe('local-dev://issuer-wallet-placeholder');
    expect(env.MIDNIGHT_PRIVATE_STATE_PASSWORD).toBe('Chain-0123456789ab!Aa');
  });

  it('refuses a raw wallet seed in place of a reference', () => {
    expect(() => loadIssuerEnv({ ...BASE_ENV, MIDNIGHT_WALLET_SEED_REF: 'b'.repeat(64) })).toThrow(
      EnvValidationError,
    );
  });

  it('treats blank chain-mode keys, as written in .env.example, as unset', () => {
    const env = loadIssuerEnv({
      ...BASE_ENV,
      MIDNIGHT_WALLET_SEED_REF: '',
      MIDNIGHT_PRIVATE_STATE_PASSWORD: '',
    });
    expect(env.MIDNIGHT_WALLET_SEED_REF).toBeUndefined();
    expect(env.MIDNIGHT_PRIVATE_STATE_PASSWORD).toBeUndefined();
  });

  it('refuses a private-state password shorter than 16 characters', () => {
    expect(() => loadIssuerEnv({ ...BASE_ENV, MIDNIGHT_PRIVATE_STATE_PASSWORD: 'short' })).toThrow(
      EnvValidationError,
    );
  });
});

describe('redactKeyRef', () => {
  it('keeps the scheme and a short tail only', () => {
    expect(redactKeyRef('local-dev://issuer-key-placeholder')).toBe('local-dev://***lder');
    expect(redactKeyRef('vault://short')).toBe('vault://***');
    expect(redactKeyRef('arn:aws:kms:eu-west-1:1:key/abcd')).toBe('***abcd');
    expect(redactKeyRef('vault://secret/x')).not.toContain('secret');
  });
});

describe('isLoopbackHost', () => {
  it('recognises loopback addresses', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('0.0.0.0')).toBe(false);
    expect(isLoopbackHost('10.0.0.5')).toBe(false);
  });
});
