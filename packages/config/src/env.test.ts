import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  API_SERVER_ONLY_KEYS,
  type ApiEnv,
  DEFAULT_BASE_SEPOLIA_CHAIN_ID,
  DEFAULT_ONCHAIN_CONFIRMATIONS,
  DEFAULT_R2_REGION,
  DEFAULT_RATE_LIMIT_MAX,
  DEFAULT_REQUEST_NETWORK_API_BASE_URL,
  DEFAULT_SEPOLIA_CHAIN_ID,
  DEFAULT_STORAGE_DRIVER,
  DEFAULT_STORAGE_FS_ROOT,
  DURABLE_STORAGE_DRIVERS,
  EnvValidationError,
  MAINNET_REFUSED_REASON,
  MAX_ASSET_BYTES_CEILING,
  MAX_SINK_UPLOAD_BYTES_CEILING,
  NON_DURABLE_STORAGE_REFUSED_REASON,
  NonDurableStorageError,
  ProductionMoneyGuardError,
  S3_CREDENTIAL_REQUIRED_REASON,
  S3_REQUIRED_KEYS,
  SERVER_ONLY_KEYS,
  STORAGE_DRIVERS,
  STORAGE_SINK_SECRET_MIN_LENGTH,
  type ServerEnv,
  apiEnvSchema,
  assertDurableStorage,
  assertNoProductionMoney,
  isDurableStorageDriver,
  isMainnetNetworkId,
  loadApiEnv,
  loadPublicEnv,
  loadServerEnv,
  nonDurableStorageViolations,
  productionMoneyViolations,
  redactApiEnv,
  redactServerEnv,
} from './env.js';

const validServer: Record<string, string> = {
  NODE_ENV: 'test',
  APP_ENV: 'local',
  ALLOW_PRODUCTION_PAYMENTS: 'false',
  APP_BASE_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  SUPABASE_URL: 'http://localhost:54321',
  SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
  R2_BUCKET: 'bucket',
  R2_ACCESS_KEY_ID: 'id',
  R2_SECRET_ACCESS_KEY: 'secret',
  PAYMENT_PROVIDER: 'fake',
  PAYMENT_API_KEY: 'pk',
  PAYMENT_WEBHOOK_SECRET: 'whsec',
  EMAIL_API_KEY: 'ek',
  MIDNIGHT_NETWORK_ID: 'undeployed',
  MIDNIGHT_NODE_URL: 'http://localhost:9944',
  MIDNIGHT_INDEXER_URL: 'http://localhost:8088/api/v1/graphql',
  MIDNIGHT_PROOF_SERVER_URL: 'http://localhost:6300',
  ISSUER_SECRET_REF: 'local-dev://issuer',
};

/**
 * A `STORAGE_DRIVER=s3` storage group (ADR-0012). The four R2 credentials are required ONLY in this
 * mode; `fs` / `memory` need none of them. Placeholder values only - this file is public.
 */
const validS3Storage: Record<string, string> = {
  STORAGE_DRIVER: 's3',
  STORAGE_SINK_SECRET: `PLACEHOLDER_SINK_SECRET_${'0'.repeat(STORAGE_SINK_SECRET_MIN_LENGTH)}`,
  MAX_ASSET_BYTES: String(MAX_ASSET_BYTES_CEILING),
  MAX_SINK_UPLOAD_BYTES: String(MAX_SINK_UPLOAD_BYTES_CEILING),
  R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
  R2_BUCKET: 'veilcommerce-assets',
  R2_ACCESS_KEY_ID: 'PLACEHOLDER_R2_ACCESS_KEY_ID',
  R2_SECRET_ACCESS_KEY: 'PLACEHOLDER_R2_SECRET_ACCESS_KEY',
  R2_REGION: 'auto',
};

/** `validServer` minus the four R2 credentials, i.e. the no-cloud-account default shape. */
function serverWithoutR2(overrides: Record<string, string> = {}): Record<string, string> {
  const source = { ...validServer, ...overrides };
  for (const key of S3_REQUIRED_KEYS) {
    if (!(key in overrides)) delete source[key];
  }
  return source;
}

const validPublic: Record<string, string> = {
  NEXT_PUBLIC_APP_ENV: 'local',
  NEXT_PUBLIC_APP_BASE_URL: 'http://localhost:3000',
  NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
  NEXT_PUBLIC_MIDNIGHT_NETWORK_ID: 'undeployed',
};

describe('loadServerEnv', () => {
  it('parses a valid local configuration with defaults applied', () => {
    const env = loadServerEnv(validServer);
    expect(env.APP_ENV).toBe('local');
    expect(env.API_PORT).toBe(4000);
    expect(env.ALLOW_PRODUCTION_PAYMENTS).toBe(false);
    expect(env.MIDNIGHT_CONTRACT_ADDRESS).toBeUndefined();
  });

  it('aggregates every missing/invalid variable into one error', () => {
    const broken = { ...validServer };
    delete broken['DATABASE_URL'];
    delete broken['PAYMENT_API_KEY'];
    broken['REDIS_URL'] = 'not-a-url';
    broken['APP_ENV'] = 'staging';

    let caught: unknown;
    try {
      loadServerEnv(broken);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EnvValidationError);
    const err = caught as EnvValidationError;
    const paths = err.issues.map((issue) => issue.path).sort();
    expect(paths).toEqual(['APP_ENV', 'DATABASE_URL', 'PAYMENT_API_KEY', 'REDIS_URL']);
    expect(err.message).toContain('4 problems');
    expect(err.message).toContain('DATABASE_URL: missing required variable');
  });

  it('treats empty MIDNIGHT_CONTRACT_ADDRESS as unset', () => {
    const env = loadServerEnv({ ...validServer, MIDNIGHT_CONTRACT_ADDRESS: '' });
    expect(env.MIDNIGHT_CONTRACT_ADDRESS).toBeUndefined();
  });

  it('refuses a mainnet network id in local/sandbox', () => {
    expect(() => loadServerEnv({ ...validServer, MIDNIGHT_NETWORK_ID: 'mainnet' })).toThrow(
      ProductionMoneyGuardError,
    );
    expect(() =>
      loadServerEnv({ ...validServer, APP_ENV: 'sandbox', MIDNIGHT_NETWORK_ID: 'MainNet' }),
    ).toThrow(ProductionMoneyGuardError);
  });

  it('refuses ALLOW_PRODUCTION_PAYMENTS=true outside production', () => {
    expect(() => loadServerEnv({ ...validServer, ALLOW_PRODUCTION_PAYMENTS: 'true' })).toThrow(
      /only valid when APP_ENV=production/,
    );
  });

  it('refuses the fake simulation adapter in production', () => {
    expect(() =>
      loadServerEnv({
        ...validServer,
        APP_ENV: 'production',
        ALLOW_PRODUCTION_PAYMENTS: 'true',
        PAYMENT_PROVIDER: 'fake',
      }),
    ).toThrow(/simulation/);
  });

  it('allows a live provider only with APP_ENV=production AND ALLOW_PRODUCTION_PAYMENTS=true', () => {
    const env = loadServerEnv({
      ...validServer,
      APP_ENV: 'production',
      ALLOW_PRODUCTION_PAYMENTS: 'true',
      PAYMENT_PROVIDER: 'coinbase',
      MIDNIGHT_NETWORK_ID: 'preprod',
    });
    expect(env.ALLOW_PRODUCTION_PAYMENTS).toBe(true);
  });

  it('refuses mainnet UNCONDITIONALLY, even in an armed production deployment (plan s7)', () => {
    let caught: unknown;
    try {
      loadServerEnv({
        ...validServer,
        APP_ENV: 'production',
        ALLOW_PRODUCTION_PAYMENTS: 'true',
        PAYMENT_PROVIDER: 'coinbase',
        MIDNIGHT_NETWORK_ID: 'mainnet',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProductionMoneyGuardError);
    expect((caught as ProductionMoneyGuardError).reasons).toEqual([
      expect.stringContaining(MAINNET_REFUSED_REASON),
    ]);
    // Any id that merely contains "mainnet" is refused as well.
    expect(
      productionMoneyViolations({
        APP_ENV: 'production',
        ALLOW_PRODUCTION_PAYMENTS: true,
        MIDNIGHT_NETWORK_ID: 'mainnet-2',
      }),
    ).toHaveLength(1);
  });

  it('binds the API and the issuer to loopback unless a host is given explicitly', () => {
    const defaults = loadServerEnv(validServer);
    expect(defaults.API_BIND_HOST).toBe('127.0.0.1');
    expect(defaults.ISSUER_BIND_HOST).toBe('127.0.0.1');
    expect(loadServerEnv({ ...validServer, API_BIND_HOST: ' 0.0.0.0 ' }).API_BIND_HOST).toBe(
      '0.0.0.0',
    );
    // Empty means "unset" is NOT accepted here: an explicit blank bind host is a config error.
    expect(() => loadServerEnv({ ...validServer, API_BIND_HOST: '' })).toThrow(/API_BIND_HOST/);
  });

  it('defaults PRIVACY_ISSUER_URL to match PRIVACY_ISSUER_PORT and accepts an override', () => {
    const defaults = loadServerEnv(validServer);
    expect(defaults.PRIVACY_ISSUER_URL).toBe('http://127.0.0.1:4100');
    expect(
      loadServerEnv({ ...validServer, PRIVACY_ISSUER_URL: 'http://privacy-issuer.internal:4100' })
        .PRIVACY_ISSUER_URL,
    ).toBe('http://privacy-issuer.internal:4100');
  });

  it('parses TRUST_PROXY as false by default, a boolean, or a list of IPs/CIDRs', () => {
    expect(loadServerEnv(validServer).TRUST_PROXY).toBe(false);
    expect(loadServerEnv({ ...validServer, TRUST_PROXY: '' }).TRUST_PROXY).toBe(false);
    expect(loadServerEnv({ ...validServer, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(loadServerEnv({ ...validServer, TRUST_PROXY: 'TRUE' }).TRUST_PROXY).toBe(true);
    expect(
      loadServerEnv({ ...validServer, TRUST_PROXY: '10.0.0.0/8, 127.0.0.1 ,::1' }).TRUST_PROXY,
    ).toEqual(['10.0.0.0/8', '127.0.0.1', '::1']);
    expect(() => loadServerEnv({ ...validServer, TRUST_PROXY: 'yes' })).toThrow(
      /TRUST_PROXY: must be "false", "true" or a comma-separated list/,
    );
    expect(() =>
      loadServerEnv({ ...validServer, TRUST_PROXY: '10.0.0.0/8, proxy.internal' }),
    ).toThrow(EnvValidationError);
  });

  it('can skip the guard explicitly (tests only)', () => {
    const env = loadServerEnv(
      { ...validServer, MIDNIGHT_NETWORK_ID: 'mainnet' },
      { skipMoneyGuard: true },
    );
    expect(env.MIDNIGHT_NETWORK_ID).toBe('mainnet');
  });

  it('redacts server-only values', () => {
    const redacted = redactServerEnv(loadServerEnv(validServer));
    expect(redacted['DATABASE_URL']).toBe('[redacted]');
    expect(redacted['ISSUER_SECRET_REF']).toBe('[redacted]');
    expect(redacted['APP_BASE_URL']).toBe('http://localhost:3000');
  });

  it('types SESSION_TTL_HOURS too, so a ServerEnv is assignable to ApiEnv (M1 design §2)', () => {
    const env = loadServerEnv(validServer);
    expect(env.SESSION_TTL_HOURS).toBe(720);
    expect(loadServerEnv({ ...validServer, SESSION_TTL_HOURS: '24' }).SESSION_TTL_HOURS).toBe(24);
    expectTypeOf<ServerEnv>().toExtend<ApiEnv>();
  });

  describe('Hushh (Pay with Hushh - NIGHT on Midnight testnet)', () => {
    it('defaults to the local devnet and the compose indexer URLs', () => {
      const env = loadServerEnv(validServer);
      expect(env.HUSHH_NETWORK).toBe('undeployed');
      expect(env.HUSHH_INDEXER_URL).toBe('http://localhost:8088/api/v4/graphql');
      expect(env.HUSHH_INDEXER_WS_URL).toBe('ws://localhost:8088/api/v4/graphql/ws');
      expect(env.HUSHH_VAULT_ADDRESS).toBeUndefined();
      expect(env.HUSHH_REGISTRY_ADDRESS).toBeUndefined();
      expect(env.HUSHH_INVOICE_TTL_SECONDS).toBe(1800);
    });

    it('accepts preprod (where Hushh is deployed) and hex address overrides', () => {
      const vault = 'c6c3efd0d1a593cf38b2930f486c7c27accef8062e978a2deceb99cc27a19980';
      const env = loadServerEnv({
        ...validServer,
        PAYMENT_PROVIDER: 'hushh',
        HUSHH_NETWORK: ' PrePROD ',
        HUSHH_VAULT_ADDRESS: `0x${vault.toUpperCase()}`,
        HUSHH_REGISTRY_ADDRESS: '',
        HUSHH_INVOICE_TTL_SECONDS: '60',
      });
      expect(env.PAYMENT_PROVIDER).toBe('hushh');
      expect(env.HUSHH_NETWORK).toBe('preprod');
      expect(env.HUSHH_VAULT_ADDRESS).toBe(`0x${vault}`);
      expect(env.HUSHH_REGISTRY_ADDRESS).toBeUndefined();
      expect(env.HUSHH_INVOICE_TTL_SECONDS).toBe(60);
      expect(() => loadServerEnv({ ...validServer, HUSHH_VAULT_ADDRESS: 'not-hex' })).toThrow(
        /HUSHH_VAULT_ADDRESS: must be a 32-byte hex contract address/,
      );
    });

    it('refuses preview (Hushh is not deployed there) and unknown networks', () => {
      expect(() => loadServerEnv({ ...validServer, HUSHH_NETWORK: 'preview' })).toThrow(
        /HUSHH_NETWORK: must be one of undeployed \| preprod/,
      );
      expect(() => loadServerEnv({ ...validServer, HUSHH_NETWORK: 'devnet' })).toThrow(
        EnvValidationError,
      );
    });

    it('refuses anything containing "mainnet" in the schema AND in the money guard', () => {
      for (const value of ['mainnet', 'MainNet', 'midnight-mainnet', 'mainnet-2']) {
        let caught: unknown;
        try {
          loadServerEnv({ ...validServer, HUSHH_NETWORK: value });
        } catch (error) {
          caught = error;
        }
        expect(caught, value).toBeInstanceOf(EnvValidationError);
        const issue = (caught as EnvValidationError).issues.find((i) => i.path === 'HUSHH_NETWORK');
        expect(issue?.message, value).toContain('targets mainnet');
        expect(issue?.message, value).toContain(MAINNET_REFUSED_REASON);
      }
      // The guard is self-contained for callers that pass values from elsewhere.
      const reasons = productionMoneyViolations({
        APP_ENV: 'production',
        ALLOW_PRODUCTION_PAYMENTS: true,
        MIDNIGHT_NETWORK_ID: 'preprod',
        PAYMENT_PROVIDER: 'hushh',
        HUSHH_NETWORK: 'mainnet',
      });
      expect(reasons).toEqual([expect.stringContaining('HUSHH_NETWORK="mainnet"')]);
      expect(
        productionMoneyViolations({
          APP_ENV: 'local',
          ALLOW_PRODUCTION_PAYMENTS: false,
          MIDNIGHT_NETWORK_ID: 'undeployed',
          PAYMENT_PROVIDER: 'hushh',
          HUSHH_NETWORK: 'undeployed',
        }),
      ).toEqual([]);
    });

    it('treats hushh as a live (non-simulation) provider for the production opt-in rule', () => {
      expect(() =>
        loadServerEnv({ ...validServer, APP_ENV: 'production', PAYMENT_PROVIDER: 'hushh' }),
      ).toThrow(
        /PAYMENT_PROVIDER="hushh" in APP_ENV=production requires ALLOW_PRODUCTION_PAYMENTS=true/,
      );
    });

    it('bounds the invoice TTL to 60..86400 seconds', () => {
      expect(() => loadServerEnv({ ...validServer, HUSHH_INVOICE_TTL_SECONDS: '59' })).toThrow(
        /HUSHH_INVOICE_TTL_SECONDS/,
      );
      expect(() => loadServerEnv({ ...validServer, HUSHH_INVOICE_TTL_SECONDS: '86401' })).toThrow(
        /HUSHH_INVOICE_TTL_SECONDS/,
      );
      expect(() => loadServerEnv({ ...validServer, HUSHH_INVOICE_TTL_SECONDS: '1.5' })).toThrow(
        /HUSHH_INVOICE_TTL_SECONDS/,
      );
    });

    it('redacts the indexer URLs (they may carry a Blockfrost project id on preprod)', () => {
      const redacted = redactServerEnv(
        loadServerEnv({
          ...validServer,
          HUSHH_NETWORK: 'preprod',
          HUSHH_INDEXER_URL: 'https://indexer.example/api/v4/graphql?project_id=preprodSECRET',
          HUSHH_INDEXER_WS_URL: 'wss://indexer.example/api/v4/graphql/ws?project_id=preprodSECRET',
        }),
      );
      expect(redacted['HUSHH_INDEXER_URL']).toBe('[redacted]');
      expect(redacted['HUSHH_INDEXER_WS_URL']).toBe('[redacted]');
      expect(JSON.stringify(redacted)).not.toContain('preprodSECRET');
      expect(redacted['HUSHH_NETWORK']).toBe('preprod');
    });
  });
});

describe('loadApiEnv (M1 design §2)', () => {
  const validApi: Record<string, string> = {
    APP_BASE_URL: 'https://shop.example.com',
    DATABASE_URL:
      'postgresql://veilcommerce_api:p@ep-pooler.neon.tech/veilcommerce?sslmode=require',
  };

  it('needs only APP_BASE_URL and DATABASE_URL; everything else defaults', () => {
    const env = loadApiEnv(validApi);
    expect(env).toEqual({
      NODE_ENV: 'development',
      APP_ENV: 'local',
      ALLOW_PRODUCTION_PAYMENTS: false,
      LOG_LEVEL: 'info',
      APP_BASE_URL: 'https://shop.example.com',
      TRUST_PROXY: false,
      RATE_LIMIT_MAX: 120,
      DATABASE_URL: validApi['DATABASE_URL'],
      SESSION_TTL_HOURS: 720,
      // Storage defaults to the no-cloud-account shape (ADR-0012): a clone gets working uploads.
      STORAGE_DRIVER: 'fs',
      STORAGE_FS_ROOT: '.veilcommerce/assets',
      MAX_ASSET_BYTES: 52_428_800,
      MAX_SINK_UPLOAD_BYTES: 1_048_576,
      R2_REGION: 'auto',
      MIDNIGHT_NETWORK_ID: 'undeployed',
      HUSHH_NETWORK: 'undeployed',
      HUSHH_INDEXER_URL: 'http://localhost:8088/api/v4/graphql',
      HUSHH_INDEXER_WS_URL: 'ws://localhost:8088/api/v4/graphql/ws',
      HUSHH_INVOICE_TTL_SECONDS: 1800,
      PAYMENT_PROVIDER: 'fake',
      REQUEST_NETWORK_API_BASE_URL: DEFAULT_REQUEST_NETWORK_API_BASE_URL,
      REQUEST_NETWORK_CHAIN_ID: DEFAULT_SEPOLIA_CHAIN_ID,
      ONCHAIN_WATCHER_CHAIN_ID: DEFAULT_BASE_SEPOLIA_CHAIN_ID,
      ONCHAIN_WATCHER_CONFIRMATIONS: DEFAULT_ONCHAIN_CONFIRMATIONS,
    });
    expect(env.REDIS_URL).toBeUndefined();
    expect(env.PAYMENT_API_KEY).toBeUndefined();
    expect(env.PAYMENT_WEBHOOK_SECRET).toBeUndefined();
    expect(env.SECRET_ENCRYPTION_KEY).toBeUndefined();
    expect(env.ONCHAIN_WATCHER_RPC_URLS).toBeUndefined();
  });

  it('does not require the worker/issuer variables and ignores unknown ones', () => {
    // A Vercel function has none of the Redis / R2 / email / Midnight node / issuer settings.
    const env = loadApiEnv({
      ...validApi,
      VERCEL: '1',
      SOME_OTHER_VAR: 'x',
      ISSUER_SECRET_REF: '',
    });
    const schemaKeys = Object.keys(apiEnvSchema.shape);
    for (const key of Object.keys(env)) expect(schemaKeys, key).toContain(key);
    expect(env).not.toHaveProperty('VERCEL');
    expect(env).not.toHaveProperty('ISSUER_SECRET_REF');
    // Absent optional keys are simply absent (zod 4), never `undefined` placeholders.
    expect(Object.keys(env)).not.toContain('REDIS_URL');
    expect(() => loadServerEnv(validApi)).toThrow(EnvValidationError);
  });

  it('aggregates missing/invalid variables under the "api" scope', () => {
    let caught: unknown;
    try {
      loadApiEnv({ DATABASE_URL: 'mysql://nope', LOG_LEVEL: 'loud' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EnvValidationError);
    const err = caught as EnvValidationError;
    expect(err.scope).toBe('api');
    expect(err.issues.map((issue) => issue.path).sort()).toEqual([
      'APP_BASE_URL',
      'DATABASE_URL',
      'LOG_LEVEL',
    ]);
    expect(err.message).toContain('Invalid api environment (3 problems)');
    expect(err.message).toContain('APP_BASE_URL: missing required variable');
  });

  it('requires an absolute http(s) APP_BASE_URL and a postgres(ql):// DATABASE_URL', () => {
    expect(() => loadApiEnv({ ...validApi, APP_BASE_URL: '/api' })).toThrow(/APP_BASE_URL/);
    expect(() => loadApiEnv({ ...validApi, APP_BASE_URL: 'ftp://shop.example.com' })).toThrow(
      /APP_BASE_URL/,
    );
    expect(loadApiEnv({ ...validApi, APP_BASE_URL: 'http://localhost:3000' }).APP_BASE_URL).toBe(
      'http://localhost:3000',
    );
    expect(
      loadApiEnv({ ...validApi, DATABASE_URL: 'postgres://u:p@localhost:5432/db' }).DATABASE_URL,
    ).toBe('postgres://u:p@localhost:5432/db');
    expect(() => loadApiEnv({ ...validApi, DATABASE_URL: 'redis://localhost' })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('treats REDIS_URL as optional: absent or empty means not configured, invalid is an error', () => {
    expect(loadApiEnv(validApi).REDIS_URL).toBeUndefined();
    expect(loadApiEnv({ ...validApi, REDIS_URL: '' }).REDIS_URL).toBeUndefined();
    expect(loadApiEnv({ ...validApi, REDIS_URL: 'rediss://cache.example:6380' }).REDIS_URL).toBe(
      'rediss://cache.example:6380',
    );
    expect(() => loadApiEnv({ ...validApi, REDIS_URL: 'http://cache.example' })).toThrow(
      /REDIS_URL/,
    );
  });

  it('bounds SESSION_TTL_HOURS to an integer 1..720 with default 720', () => {
    expect(loadApiEnv(validApi).SESSION_TTL_HOURS).toBe(720);
    expect(loadApiEnv({ ...validApi, SESSION_TTL_HOURS: '1' }).SESSION_TTL_HOURS).toBe(1);
    expect(loadApiEnv({ ...validApi, SESSION_TTL_HOURS: '720' }).SESSION_TTL_HOURS).toBe(720);
    for (const bad of ['0', '721', '1.5', '-24', 'month']) {
      expect(() => loadApiEnv({ ...validApi, SESSION_TTL_HOURS: bad }), bad).toThrow(
        /SESSION_TTL_HOURS/,
      );
    }
  });

  it('bounds RATE_LIMIT_MAX to an integer 1..1000000 with default 120', () => {
    expect(loadApiEnv(validApi).RATE_LIMIT_MAX).toBe(DEFAULT_RATE_LIMIT_MAX);
    // An empty value means "unset" (a `.env` that lists the key but leaves it blank).
    expect(loadApiEnv({ ...validApi, RATE_LIMIT_MAX: '' }).RATE_LIMIT_MAX).toBe(
      DEFAULT_RATE_LIMIT_MAX,
    );
    expect(loadApiEnv({ ...validApi, RATE_LIMIT_MAX: '1' }).RATE_LIMIT_MAX).toBe(1);
    expect(loadApiEnv({ ...validApi, RATE_LIMIT_MAX: '1000000' }).RATE_LIMIT_MAX).toBe(1_000_000);
    for (const bad of ['0', '-1', '1.5', '1000001', 'none']) {
      expect(() => loadApiEnv({ ...validApi, RATE_LIMIT_MAX: bad }), bad).toThrow(/RATE_LIMIT_MAX/);
    }
    // The server schema carries it too, so a ServerEnv stays assignable to an ApiEnv.
    expect(loadServerEnv({ ...validServer, RATE_LIMIT_MAX: '7' }).RATE_LIMIT_MAX).toBe(7);
  });

  it('parses TRUST_PROXY with the server rules (false by default, boolean or CIDR list)', () => {
    expect(loadApiEnv(validApi).TRUST_PROXY).toBe(false);
    expect(loadApiEnv({ ...validApi, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
    expect(loadApiEnv({ ...validApi, TRUST_PROXY: '10.0.0.0/8' }).TRUST_PROXY).toEqual([
      '10.0.0.0/8',
    ]);
    expect(() => loadApiEnv({ ...validApi, TRUST_PROXY: 'yes' })).toThrow(/TRUST_PROXY/);
  });

  it('applies NODE_ENV / APP_ENV / LOG_LEVEL enums', () => {
    const env = loadApiEnv({
      ...validApi,
      NODE_ENV: 'production',
      APP_ENV: 'sandbox',
      LOG_LEVEL: 'warn',
    });
    expect(env.NODE_ENV).toBe('production');
    expect(env.APP_ENV).toBe('sandbox');
    expect(env.LOG_LEVEL).toBe('warn');
    expect(() => loadApiEnv({ ...validApi, APP_ENV: 'staging' })).toThrow(/APP_ENV/);
    expect(() => loadApiEnv({ ...validApi, NODE_ENV: 'prod' })).toThrow(/NODE_ENV/);
  });

  it('refuses a mainnet MIDNIGHT_NETWORK_ID unconditionally, even when production is armed', () => {
    expect(() => loadApiEnv({ ...validApi, MIDNIGHT_NETWORK_ID: 'mainnet' })).toThrow(
      ProductionMoneyGuardError,
    );
    let caught: unknown;
    try {
      loadApiEnv({
        ...validApi,
        APP_ENV: 'production',
        ALLOW_PRODUCTION_PAYMENTS: 'true',
        PAYMENT_PROVIDER: 'coinbase',
        MIDNIGHT_NETWORK_ID: 'Midnight-MainNet',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProductionMoneyGuardError);
    expect((caught as ProductionMoneyGuardError).reasons).toEqual([
      expect.stringContaining(MAINNET_REFUSED_REASON),
    ]);
  });

  it('refuses a mainnet or preview HUSHH_NETWORK in the schema itself', () => {
    for (const value of ['mainnet', 'MainNet', 'hushh-mainnet']) {
      let caught: unknown;
      try {
        loadApiEnv({ ...validApi, HUSHH_NETWORK: value });
      } catch (error) {
        caught = error;
      }
      expect(caught, value).toBeInstanceOf(EnvValidationError);
      const issue = (caught as EnvValidationError).issues.find((i) => i.path === 'HUSHH_NETWORK');
      expect(issue?.message, value).toContain(MAINNET_REFUSED_REASON);
    }
    expect(() => loadApiEnv({ ...validApi, HUSHH_NETWORK: 'preview' })).toThrow(
      /HUSHH_NETWORK: must be one of undeployed \| preprod/,
    );
    expect(loadApiEnv({ ...validApi, HUSHH_NETWORK: ' PrePROD ' }).HUSHH_NETWORK).toBe('preprod');
  });

  it('applies the money guard: fake refused in production, live providers need the double opt-in', () => {
    expect(() => loadApiEnv({ ...validApi, ALLOW_PRODUCTION_PAYMENTS: 'true' })).toThrow(
      /only valid when APP_ENV=production/,
    );
    expect(() =>
      loadApiEnv({ ...validApi, APP_ENV: 'production', ALLOW_PRODUCTION_PAYMENTS: 'true' }),
    ).toThrow(/PAYMENT_PROVIDER="fake" \(simulation\) is not permitted in APP_ENV=production/);
    expect(() =>
      loadApiEnv({ ...validApi, APP_ENV: 'production', PAYMENT_PROVIDER: 'hushh' }),
    ).toThrow(/requires ALLOW_PRODUCTION_PAYMENTS=true/);
    const armed = loadApiEnv({
      ...validApi,
      APP_ENV: 'production',
      ALLOW_PRODUCTION_PAYMENTS: 'true',
      PAYMENT_PROVIDER: 'btcpay',
      MIDNIGHT_NETWORK_ID: 'preprod',
    });
    expect(armed.ALLOW_PRODUCTION_PAYMENTS).toBe(true);
    expect(armed.PAYMENT_PROVIDER).toBe('btcpay');
    expect(() => loadApiEnv({ ...validApi, PAYMENT_PROVIDER: 'stripe' })).toThrow(
      /PAYMENT_PROVIDER/,
    );
  });

  it('can skip the money guard explicitly (tests only) but never the schema', () => {
    expect(
      loadApiEnv({ ...validApi, MIDNIGHT_NETWORK_ID: 'mainnet' }, { skipMoneyGuard: true })
        .MIDNIGHT_NETWORK_ID,
    ).toBe('mainnet');
    expect(() =>
      loadApiEnv({ ...validApi, HUSHH_NETWORK: 'mainnet' }, { skipMoneyGuard: true }),
    ).toThrow(EnvValidationError);
  });

  it('redacts DATABASE_URL and REDIS_URL (every api key that is server-only) and nothing else', () => {
    const env = loadApiEnv({
      ...validApi,
      ...validS3Storage,
      REDIS_URL: 'rediss://default:REDISSECRET@cache.example:6380',
      PAYMENT_API_KEY: 'pk_test',
      PAYMENT_WEBHOOK_SECRET: 'whsec_test',
      SECRET_ENCRYPTION_KEY: `PLACEHOLDER_SECRET_ENCRYPTION_KEY_${'0'.repeat(STORAGE_SINK_SECRET_MIN_LENGTH)}`,
    });
    const redacted = redactApiEnv(env);
    expect(redacted['DATABASE_URL']).toBe('[redacted]');
    expect(redacted['REDIS_URL']).toBe('[redacted]');
    expect(redacted['APP_BASE_URL']).toBe('https://shop.example.com');
    expect(redacted['SESSION_TTL_HOURS']).toBe(720);
    expect(JSON.stringify(redacted)).not.toContain('REDISSECRET');
    expect(JSON.stringify(redacted)).not.toContain('veilcommerce_api:p@');

    // Every API server-only key is set in this fixture, so each must come back as "[redacted]".
    for (const key of API_SERVER_ONLY_KEYS) expect(redacted[key], key).toBe('[redacted]');
    // The non-secret storage knobs stay readable; a log line must still show the driver in use.
    expect(redacted['STORAGE_DRIVER']).toBe('s3');
    expect(redacted['R2_REGION']).toBe('auto');
    expect(redacted['MAX_ASSET_BYTES']).toBe(MAX_ASSET_BYTES_CEILING);
    // An unset optional secret stays undefined rather than being printed as "[redacted]".
    expect(redactApiEnv(loadApiEnv(validApi))['REDIS_URL']).toBeUndefined();
    expect(redactApiEnv(loadApiEnv(validApi))['STORAGE_SINK_SECRET']).toBeUndefined();
  });

  it('API_SERVER_ONLY_KEYS equals exactly SERVER_ONLY_KEYS intersected with the api schema keys', () => {
    // Adding a secret to only one of the two lists must fail here: `redactApiEnv` uses the full
    // SERVER_ONLY_KEYS list, but API_SERVER_ONLY_KEYS is what callers iterate.
    const apiKeys = Object.keys(apiEnvSchema.shape);
    const sharedSecretKeys = (SERVER_ONLY_KEYS as readonly string[]).filter((key) =>
      apiKeys.includes(key),
    );
    expect([...API_SERVER_ONLY_KEYS].sort()).toEqual([...sharedSecretKeys].sort());
    expect([...API_SERVER_ONLY_KEYS].sort()).toEqual([
      'DATABASE_URL',
      'HUSHH_INDEXER_URL',
      'HUSHH_INDEXER_WS_URL',
      'PAYMENT_API_KEY',
      'PAYMENT_WEBHOOK_SECRET',
      'R2_ACCESS_KEY_ID',
      'R2_BUCKET',
      'R2_ENDPOINT',
      'R2_SECRET_ACCESS_KEY',
      'REDIS_URL',
      'SECRET_ENCRYPTION_KEY',
      'STORAGE_SINK_SECRET',
    ]);
  });

  it('accepts a full server env (ApiEnv is a subset of ServerEnv)', () => {
    const server = loadServerEnv(validServer);
    const api = loadApiEnv(validServer);
    for (const key of Object.keys(apiEnvSchema.shape) as (keyof ApiEnv)[]) {
      expect(api[key], key).toEqual(server[key]);
    }
  });

  it('parses every shared key identically, including the storage group in both fs and s3 mode', () => {
    // Invariant 1 (M2 design §4): a key in apiEnvSchema must exist in serverEnvSchema with an
    // IDENTICAL parser. Defaults alone would hide a drift, so compare real values too.
    for (const source of [
      serverWithoutR2(),
      { ...validServer, ...validS3Storage },
      { ...validServer, STORAGE_DRIVER: 'memory', STORAGE_FS_ROOT: ' /tmp/veil-assets ' },
      { ...validServer, MAX_ASSET_BYTES: '4096', MAX_SINK_UPLOAD_BYTES: '2048', R2_REGION: 'enam' },
    ] as Record<string, string>[]) {
      const server = loadServerEnv(source);
      const api = loadApiEnv(source);
      for (const key of Object.keys(apiEnvSchema.shape) as (keyof ApiEnv)[]) {
        expect(api[key], key).toEqual(server[key]);
      }
      // zod 4 omits absent optional keys entirely, so key PRESENCE must agree between the two
      // schemas as well: an optional key that one schema defaults and the other omits is a drift.
      expect(Object.keys(api).sort()).toEqual(
        Object.keys(apiEnvSchema.shape)
          .filter((key) => key in server)
          .sort(),
      );
    }
  });
});

describe('private asset storage (ADR-0012, M2 design §4)', () => {
  const validApi: Record<string, string> = {
    APP_BASE_URL: 'https://shop.example.com',
    DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  };

  it('mirrors the driver list and marks only s3 durable', () => {
    expect(STORAGE_DRIVERS).toEqual(['memory', 'fs', 's3']);
    expect(DURABLE_STORAGE_DRIVERS).toEqual(['s3']);
    expect(isDurableStorageDriver('s3')).toBe(true);
    for (const driver of ['fs', 'memory', 'blob', '']) {
      expect(isDurableStorageDriver(driver), driver).toBe(false);
    }
    expect(DEFAULT_STORAGE_DRIVER).toBe('fs');
  });

  it('defaults to the no-cloud-account shape so a fresh clone can upload', () => {
    const env = loadServerEnv(serverWithoutR2());
    expect(env.STORAGE_DRIVER).toBe(DEFAULT_STORAGE_DRIVER);
    expect(env.STORAGE_FS_ROOT).toBe(DEFAULT_STORAGE_FS_ROOT);
    expect(env.MAX_ASSET_BYTES).toBe(MAX_ASSET_BYTES_CEILING);
    expect(env.MAX_SINK_UPLOAD_BYTES).toBe(MAX_SINK_UPLOAD_BYTES_CEILING);
    expect(env.R2_REGION).toBe(DEFAULT_R2_REGION);
    expect(env.STORAGE_SINK_SECRET).toBeUndefined();
    // zod 4 omits absent optional keys entirely rather than setting them to undefined.
    for (const key of [...S3_REQUIRED_KEYS, 'STORAGE_SINK_SECRET']) {
      expect(Object.keys(env), key).not.toContain(key);
    }
  });

  it('rejects an unknown driver by name', () => {
    for (const bad of ['blob', 'r2', 'S3', 'fs ', '']) {
      expect(() => loadServerEnv({ ...validServer, STORAGE_DRIVER: bad }), bad).toThrow(
        /STORAGE_DRIVER/,
      );
    }
  });

  describe('the s3 credential requirement is a schema superRefine, not a driver check', () => {
    it('accepts a complete s3 configuration in both schemas', () => {
      const server = loadServerEnv({ ...validServer, ...validS3Storage });
      expect(server.STORAGE_DRIVER).toBe('s3');
      expect(server.R2_ENDPOINT).toBe('https://acct.r2.cloudflarestorage.com');
      expect(server.R2_BUCKET).toBe('veilcommerce-assets');
      expect(server.R2_REGION).toBe('auto');

      const api = loadApiEnv({ ...validApi, ...validS3Storage });
      expect(api.STORAGE_DRIVER).toBe('s3');
      expect(api.R2_ACCESS_KEY_ID).toBe('PLACEHOLDER_R2_ACCESS_KEY_ID');
    });

    it('names each missing R2_* variable, one issue per variable', () => {
      for (const missing of S3_REQUIRED_KEYS) {
        const source = { ...validApi, ...validS3Storage };
        delete source[missing];
        let caught: unknown;
        try {
          loadApiEnv(source);
        } catch (error) {
          caught = error;
        }
        expect(caught, missing).toBeInstanceOf(EnvValidationError);
        const err = caught as EnvValidationError;
        expect(err.scope, missing).toBe('api');
        expect(
          err.issues.map((issue) => issue.path),
          missing,
        ).toEqual([missing]);
        expect(err.issues[0]?.message, missing).toBe(S3_CREDENTIAL_REQUIRED_REASON);
        expect(err.message, missing).toContain(`${missing}: ${S3_CREDENTIAL_REQUIRED_REASON}`);
      }
    });

    it('aggregates all four when none are configured, in both schemas', () => {
      for (const [scope, load, base] of [
        ['server', loadServerEnv, serverWithoutR2({ STORAGE_DRIVER: 's3' })],
        ['api', loadApiEnv, { ...validApi, STORAGE_DRIVER: 's3' }],
      ] as const) {
        let caught: unknown;
        try {
          load(base);
        } catch (error) {
          caught = error;
        }
        expect(caught, scope).toBeInstanceOf(EnvValidationError);
        const err = caught as EnvValidationError;
        expect(err.scope, scope).toBe(scope);
        expect(err.issues.map((issue) => issue.path).sort(), scope).toEqual(
          [...S3_REQUIRED_KEYS].sort(),
        );
        expect(err.message, scope).toContain('4 problems');
      }
    });

    it('treats an EMPTY R2_* value as missing rather than as a satisfied requirement', () => {
      // This is the trap `optionalString` creates: '' becomes undefined, so a .env with
      // `R2_BUCKET=` must still be refused under s3 instead of signing with an empty bucket.
      for (const blank of ['', '   ']) {
        const source = { ...validApi, ...validS3Storage, R2_BUCKET: blank };
        expect(() => loadApiEnv(source), JSON.stringify(blank)).toThrow(
          `R2_BUCKET: ${S3_CREDENTIAL_REQUIRED_REASON}`,
        );
      }
    });

    it('does NOT require any R2_* variable for the fs and memory drivers', () => {
      for (const driver of ['fs', 'memory'] as const) {
        const server = loadServerEnv(serverWithoutR2({ STORAGE_DRIVER: driver }));
        expect(server.STORAGE_DRIVER, driver).toBe(driver);
        expect(server.R2_ENDPOINT, driver).toBeUndefined();
        const api = loadApiEnv({ ...validApi, STORAGE_DRIVER: driver });
        expect(api.STORAGE_DRIVER, driver).toBe(driver);
        expect(api.R2_BUCKET, driver).toBeUndefined();
      }
    });

    it('still validates the SHAPE of an R2_* value even when the driver does not need it', () => {
      // Making the keys optional must not make them lax: a malformed endpoint is an error whether
      // or not s3 is selected, so switching the driver later cannot surface a new failure.
      expect(() =>
        loadApiEnv({ ...validApi, R2_ENDPOINT: 'acct.r2.cloudflarestorage.com' }),
      ).toThrow(/R2_ENDPOINT/);
      expect(() => loadApiEnv({ ...validApi, R2_ENDPOINT: 'ftp://acct.example' })).toThrow(
        /R2_ENDPOINT/,
      );
      expect(() =>
        loadApiEnv({ ...validApi, ...validS3Storage, R2_ENDPOINT: 'not a url' }),
      ).toThrow(/R2_ENDPOINT/);
    });
  });

  describe('empty string means unset', () => {
    it('falls back to the default for STORAGE_FS_ROOT, R2_REGION and the byte ceilings', () => {
      const env = loadApiEnv({
        ...validApi,
        STORAGE_FS_ROOT: '',
        R2_REGION: '   ',
        MAX_ASSET_BYTES: '',
        MAX_SINK_UPLOAD_BYTES: '',
      });
      expect(env.STORAGE_FS_ROOT).toBe(DEFAULT_STORAGE_FS_ROOT);
      expect(env.R2_REGION).toBe(DEFAULT_R2_REGION);
      expect(env.MAX_ASSET_BYTES).toBe(MAX_ASSET_BYTES_CEILING);
      expect(env.MAX_SINK_UPLOAD_BYTES).toBe(MAX_SINK_UPLOAD_BYTES_CEILING);
    });

    it('reads as unset for the optional secrets, exactly like the REDIS_URL precedent', () => {
      const blank = {
        STORAGE_SINK_SECRET: '',
        R2_ENDPOINT: '',
        R2_BUCKET: '  ',
        R2_ACCESS_KEY_ID: '',
        R2_SECRET_ACCESS_KEY: '',
        REDIS_URL: '',
      };
      const env = loadApiEnv({ ...validApi, ...blank }) as Record<string, unknown>;
      for (const key of Object.keys(blank)) {
        expect(env[key], key).toBeUndefined();
      }
      // Precedent detail worth pinning: zod 4 omits a key that is ABSENT from the source, but a key
      // that is PRESENT and empty survives as an own property holding `undefined`. Consumers must
      // therefore test the value, not `in` / `Object.keys`, and the s3 refinement does exactly that.
      expect(Object.keys(loadApiEnv({ ...validApi, ...blank }))).toEqual(
        expect.arrayContaining(['REDIS_URL', 'R2_ENDPOINT']),
      );
      expect(Object.keys(loadApiEnv(validApi))).not.toEqual(
        expect.arrayContaining(['REDIS_URL', 'R2_ENDPOINT']),
      );
    });

    it('trims surrounding whitespace on the values it does keep', () => {
      const env = loadApiEnv({
        ...validApi,
        STORAGE_FS_ROOT: ' /srv/veil/assets ',
        R2_BUCKET: ' veilcommerce-assets ',
        R2_REGION: ' enam ',
      });
      expect(env.STORAGE_FS_ROOT).toBe('/srv/veil/assets');
      expect(env.R2_BUCKET).toBe('veilcommerce-assets');
      expect(env.R2_REGION).toBe('enam');
    });
  });

  describe('STORAGE_SINK_SECRET', () => {
    it(`requires at least ${STORAGE_SINK_SECRET_MIN_LENGTH} characters when it is set at all`, () => {
      const short = 'a'.repeat(STORAGE_SINK_SECRET_MIN_LENGTH - 1);
      expect(() => loadApiEnv({ ...validApi, STORAGE_SINK_SECRET: short })).toThrow(
        new RegExp(`STORAGE_SINK_SECRET: must be at least ${STORAGE_SINK_SECRET_MIN_LENGTH}`),
      );
      const exact = 'a'.repeat(STORAGE_SINK_SECRET_MIN_LENGTH);
      expect(loadApiEnv({ ...validApi, STORAGE_SINK_SECRET: exact }).STORAGE_SINK_SECRET).toBe(
        exact,
      );
      // Whitespace is trimmed BEFORE the length check, so padding cannot buy length.
      expect(() => loadApiEnv({ ...validApi, STORAGE_SINK_SECRET: `  ${short}  ` })).toThrow(
        /STORAGE_SINK_SECRET/,
      );
    });

    it('is server-only in both lists, so neither logger can print it', () => {
      expect(SERVER_ONLY_KEYS).toContain('STORAGE_SINK_SECRET');
      expect(API_SERVER_ONLY_KEYS).toContain('STORAGE_SINK_SECRET');
      const secret = `PLACEHOLDER_SINK_SECRET_${'0'.repeat(STORAGE_SINK_SECRET_MIN_LENGTH)}`;
      const api = redactApiEnv(loadApiEnv({ ...validApi, STORAGE_SINK_SECRET: secret }));
      const server = redactServerEnv(
        loadServerEnv({ ...validServer, STORAGE_SINK_SECRET: secret }),
      );
      expect(api['STORAGE_SINK_SECRET']).toBe('[redacted]');
      expect(server['STORAGE_SINK_SECRET']).toBe('[redacted]');
      expect(JSON.stringify(api)).not.toContain(secret);
      expect(JSON.stringify(server)).not.toContain(secret);
    });
  });

  describe('byte ceilings', () => {
    it('accepts 1..the hard ceiling and refuses anything above it', () => {
      expect(loadApiEnv({ ...validApi, MAX_ASSET_BYTES: '1' }).MAX_ASSET_BYTES).toBe(1);
      expect(
        loadApiEnv({ ...validApi, MAX_ASSET_BYTES: String(MAX_ASSET_BYTES_CEILING) })
          .MAX_ASSET_BYTES,
      ).toBe(MAX_ASSET_BYTES_CEILING);
      for (const bad of ['0', '-1', '1.5', 'lots', String(MAX_ASSET_BYTES_CEILING + 1)]) {
        expect(() => loadApiEnv({ ...validApi, MAX_ASSET_BYTES: bad }), bad).toThrow(
          /MAX_ASSET_BYTES/,
        );
      }
    });

    it('caps the dev-only sink at the ADR-0010 bridge limit, well below the asset ceiling', () => {
      expect(MAX_SINK_UPLOAD_BYTES_CEILING).toBeLessThan(MAX_ASSET_BYTES_CEILING);
      expect(loadApiEnv({ ...validApi, MAX_SINK_UPLOAD_BYTES: '1024' }).MAX_SINK_UPLOAD_BYTES).toBe(
        1024,
      );
      expect(() =>
        loadApiEnv({
          ...validApi,
          MAX_SINK_UPLOAD_BYTES: String(MAX_SINK_UPLOAD_BYTES_CEILING + 1),
        }),
      ).toThrow(/MAX_SINK_UPLOAD_BYTES/);
      // The asset ceiling is not an acceptable sink limit: a 50 MiB body never fits the bridge.
      expect(() =>
        loadApiEnv({ ...validApi, MAX_SINK_UPLOAD_BYTES: String(MAX_ASSET_BYTES_CEILING) }),
      ).toThrow(/MAX_SINK_UPLOAD_BYTES/);
    });
  });

  describe('nonDurableStorageViolations / assertDurableStorage', () => {
    it('allows a non-durable driver in local development and under vitest', () => {
      for (const driver of ['memory', 'fs'] as const) {
        expect(
          nonDurableStorageViolations({
            APP_ENV: 'local',
            NODE_ENV: 'development',
            STORAGE_DRIVER: driver,
          }),
          driver,
        ).toEqual([]);
        // CI runs with APP_ENV=sandbox on Vercel previews but NODE_ENV=test under vitest.
        expect(
          nonDurableStorageViolations({
            APP_ENV: 'sandbox',
            NODE_ENV: 'test',
            STORAGE_DRIVER: driver,
          }),
          driver,
        ).toEqual([]);
      }
    });

    it('refuses a non-durable driver in sandbox and production, naming the variable and the fix', () => {
      for (const appEnv of ['sandbox', 'production'] as const) {
        for (const driver of ['memory', 'fs'] as const) {
          const reasons = nonDurableStorageViolations({
            APP_ENV: appEnv,
            NODE_ENV: 'production',
            STORAGE_DRIVER: driver,
          });
          expect(reasons, `${appEnv}/${driver}`).toHaveLength(1);
          expect(reasons[0]).toContain(`STORAGE_DRIVER="${driver}"`);
          expect(reasons[0]).toContain(NON_DURABLE_STORAGE_REFUSED_REASON);
          expect(reasons[0]).toContain('STORAGE_DRIVER=s3');
          expect(() =>
            assertDurableStorage({
              APP_ENV: appEnv,
              NODE_ENV: 'production',
              STORAGE_DRIVER: driver,
            }),
          ).toThrow(NonDurableStorageError);
        }
      }
      // An absent NODE_ENV is not an escape hatch either.
      expect(
        nonDurableStorageViolations({ APP_ENV: 'production', STORAGE_DRIVER: 'fs' }),
      ).toHaveLength(1);
    });

    it('never complains about the durable driver', () => {
      for (const appEnv of ['local', 'sandbox', 'production'] as const) {
        expect(
          nonDurableStorageViolations({ APP_ENV: appEnv, STORAGE_DRIVER: 's3' }),
          appEnv,
        ).toEqual([]);
        expect(() => assertDurableStorage({ APP_ENV: appEnv, STORAGE_DRIVER: 's3' })).not.toThrow();
      }
    });

    it('is NOT applied by the loaders: a sandbox API still boots and fails per-route with 503', () => {
      // M2 design §2.4: when storage is not configured the asset routes answer 503 while the rest of
      // the API keeps working. A schema-level refusal would take the whole deployment down instead.
      const env = loadApiEnv({ ...validApi, APP_ENV: 'sandbox', NODE_ENV: 'production' });
      expect(env.STORAGE_DRIVER).toBe('fs');
      expect(() => assertDurableStorage(env)).toThrow(NonDurableStorageError);
    });
  });
});

describe('productionMoneyViolations / assertNoProductionMoney', () => {
  it('returns no violations for a local devnet configuration', () => {
    expect(
      productionMoneyViolations({
        APP_ENV: 'local',
        ALLOW_PRODUCTION_PAYMENTS: false,
        MIDNIGHT_NETWORK_ID: 'undeployed',
        PAYMENT_PROVIDER: 'fake',
      }),
    ).toEqual([]);
  });

  it('flags a live provider in production without the explicit opt-in', () => {
    const reasons = productionMoneyViolations({
      APP_ENV: 'production',
      ALLOW_PRODUCTION_PAYMENTS: false,
      MIDNIGHT_NETWORK_ID: 'preprod',
      PAYMENT_PROVIDER: 'coinbase',
    });
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/requires ALLOW_PRODUCTION_PAYMENTS=true/);
  });

  it('lists multiple reasons at once', () => {
    expect(() =>
      assertNoProductionMoney({
        APP_ENV: 'sandbox',
        ALLOW_PRODUCTION_PAYMENTS: true,
        MIDNIGHT_NETWORK_ID: 'mainnet',
      }),
    ).toThrow(ProductionMoneyGuardError);
    const reasons = productionMoneyViolations({
      APP_ENV: 'sandbox',
      ALLOW_PRODUCTION_PAYMENTS: true,
      MIDNIGHT_NETWORK_ID: 'mainnet',
    });
    expect(reasons).toHaveLength(2);
  });

  it('isMainnetNetworkId is case/whitespace insensitive', () => {
    expect(isMainnetNetworkId(' MAINNET ')).toBe(true);
    expect(isMainnetNetworkId('preprod')).toBe(false);
  });
});

describe('loadPublicEnv', () => {
  it('parses valid public env', () => {
    const env = loadPublicEnv(validPublic);
    expect(env.NEXT_PUBLIC_APP_BASE_URL).toBe('http://localhost:3000');
    expect(env.NEXT_PUBLIC_APP_ENV).toBe('local');
  });

  it('NEXT_PUBLIC_API_BASE_URL is optional (absent = same-origin /api) and absolute when set', () => {
    expect(loadPublicEnv(validPublic).NEXT_PUBLIC_API_BASE_URL).toBeUndefined();
    expect(
      loadPublicEnv({ ...validPublic, NEXT_PUBLIC_API_BASE_URL: '' }).NEXT_PUBLIC_API_BASE_URL,
    ).toBeUndefined();
    expect(
      loadPublicEnv({ ...validPublic, NEXT_PUBLIC_API_BASE_URL: 'http://localhost:4000' })
        .NEXT_PUBLIC_API_BASE_URL,
    ).toBe('http://localhost:4000');
    for (const bad of ['/api', 'localhost:4000', 'ws://api.example']) {
      expect(() => loadPublicEnv({ ...validPublic, NEXT_PUBLIC_API_BASE_URL: bad }), bad).toThrow(
        /NEXT_PUBLIC_API_BASE_URL/,
      );
    }
  });

  it('aggregates missing public vars (base URL required; Supabase reserved for ADR-0011, optional)', () => {
    expect(() => loadPublicEnv({})).toThrow(EnvValidationError);
    try {
      loadPublicEnv({});
    } catch (error) {
      const err = error as EnvValidationError;
      expect(err.scope).toBe('public');
      expect(err.issues.map((i) => i.path)).toContain('NEXT_PUBLIC_APP_BASE_URL');
      expect(err.issues.map((i) => i.path)).not.toContain('NEXT_PUBLIC_SUPABASE_URL');
    }
    const minimal = loadPublicEnv({ NEXT_PUBLIC_APP_BASE_URL: 'https://shop.example.com' });
    expect(minimal.NEXT_PUBLIC_SUPABASE_URL).toBeUndefined();
    expect(minimal.NEXT_PUBLIC_SUPABASE_ANON_KEY).toBeUndefined();
    expect(() =>
      loadPublicEnv({
        NEXT_PUBLIC_APP_BASE_URL: 'https://shop.example.com',
        NEXT_PUBLIC_SUPABASE_URL: 'not a url',
      }),
    ).toThrow(EnvValidationError);
  });

  it('refuses mainnet in the browser bundle unconditionally', () => {
    expect(() =>
      loadPublicEnv({ ...validPublic, NEXT_PUBLIC_MIDNIGHT_NETWORK_ID: 'mainnet' }),
    ).toThrow(ProductionMoneyGuardError);
    expect(() =>
      loadPublicEnv({
        ...validPublic,
        NEXT_PUBLIC_APP_ENV: 'production',
        NEXT_PUBLIC_MIDNIGHT_NETWORK_ID: 'mainnet',
      }),
    ).toThrow(ProductionMoneyGuardError);
  });

  it('defaults the Hushh island to the local devnet and /hushh/zk', () => {
    const env = loadPublicEnv(validPublic);
    expect(env.NEXT_PUBLIC_HUSHH_NETWORK).toBe('undeployed');
    expect(env.NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE).toBe('/hushh/zk');
    expect(
      loadPublicEnv({
        ...validPublic,
        NEXT_PUBLIC_HUSHH_NETWORK: 'preprod',
        NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE: 'https://cdn.example/hushh/zk',
      }).NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE,
    ).toBe('https://cdn.example/hushh/zk');
    expect(() =>
      loadPublicEnv({ ...validPublic, NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE: 'relative/path' }),
    ).toThrow(EnvValidationError);
  });

  it('refuses a Hushh network that is preview or contains "mainnet" in the browser bundle', () => {
    expect(() => loadPublicEnv({ ...validPublic, NEXT_PUBLIC_HUSHH_NETWORK: 'preview' })).toThrow(
      EnvValidationError,
    );
    expect(() => loadPublicEnv({ ...validPublic, NEXT_PUBLIC_HUSHH_NETWORK: 'mainnet' })).toThrow(
      /NEXT_PUBLIC_HUSHH_NETWORK: .*mainnet/,
    );
  });
});
