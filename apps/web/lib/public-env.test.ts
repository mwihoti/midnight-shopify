import { afterEach, describe, expect, it } from 'vitest';

import {
  describeMidnightNetwork,
  getPublicEnv,
  parsePublicEnv,
  readPublicEnvSource,
  resetPublicEnvCache,
} from './public-env';

const VALID = {
  NEXT_PUBLIC_APP_ENV: 'local',
  NEXT_PUBLIC_APP_BASE_URL: 'http://localhost:3000',
  NEXT_PUBLIC_API_BASE_URL: 'http://localhost:4000',
  NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_PLACEHOLDER',
  NEXT_PUBLIC_MIDNIGHT_NETWORK_ID: 'undeployed',
  NEXT_PUBLIC_MIDNIGHT_CONTRACT_ADDRESS: '',
};

describe('public env', () => {
  afterEach(() => {
    resetPublicEnvCache();
    for (const key of Object.keys(VALID)) delete process.env[key];
  });

  it('parses the .env.example placeholder values', () => {
    const env = parsePublicEnv(VALID);
    expect(env.NEXT_PUBLIC_APP_ENV).toBe('local');
    expect(env.NEXT_PUBLIC_MIDNIGHT_NETWORK_ID).toBe('undeployed');
  });

  it('treats NEXT_PUBLIC_API_BASE_URL as optional (same-origin /api when absent, M1 design §2)', () => {
    const { NEXT_PUBLIC_API_BASE_URL: _omitted, ...withoutApi } = VALID;
    const env = parsePublicEnv(withoutApi);
    expect(env.NEXT_PUBLIC_API_BASE_URL).toBeUndefined();
    expect(
      parsePublicEnv({ ...VALID, NEXT_PUBLIC_API_BASE_URL: '' }).NEXT_PUBLIC_API_BASE_URL,
    ).toBeUndefined();
    expect(() => parsePublicEnv({ ...VALID, NEXT_PUBLIC_API_BASE_URL: 'not a url' })).toThrowError(
      /NEXT_PUBLIC_API_BASE_URL/,
    );
  });

  it('only ever reads NEXT_PUBLIC_* names', () => {
    for (const key of Object.keys(readPublicEnvSource())) {
      expect(key.startsWith('NEXT_PUBLIC_')).toBe(true);
    }
  });

  it('reports every invalid variable at once (Supabase vars are optional until M1)', () => {
    expect(() =>
      parsePublicEnv({
        NEXT_PUBLIC_SUPABASE_URL: 'not a url',
        NEXT_PUBLIC_HUSHH_NETWORK: 'preview',
      }),
    ).toThrowError(
      /NEXT_PUBLIC_APP_BASE_URL[\s\S]*NEXT_PUBLIC_SUPABASE_URL[\s\S]*NEXT_PUBLIC_HUSHH_NETWORK/,
    );
    expect(() => parsePublicEnv({})).toThrowError(/NEXT_PUBLIC_APP_BASE_URL/);
    expect(() => parsePublicEnv({})).not.toThrowError(/SUPABASE/);
  });

  it('refuses a mainnet network id unconditionally (even with NEXT_PUBLIC_APP_ENV=production)', () => {
    expect(() =>
      parsePublicEnv({ ...VALID, NEXT_PUBLIC_MIDNIGHT_NETWORK_ID: 'mainnet' }),
    ).toThrowError(/mainnet/);
    expect(() =>
      parsePublicEnv({
        ...VALID,
        NEXT_PUBLIC_APP_ENV: 'production',
        NEXT_PUBLIC_MIDNIGHT_NETWORK_ID: 'mainnet',
      }),
    ).toThrowError(/mainnet/);
  });

  it('caches the process env once validated', () => {
    Object.assign(process.env, VALID);
    const first = getPublicEnv();
    process.env['NEXT_PUBLIC_APP_BASE_URL'] = 'http://changed.example';
    expect(getPublicEnv()).toBe(first);
  });

  it('labels the network as testnet only', () => {
    expect(describeMidnightNetwork({ NEXT_PUBLIC_MIDNIGHT_NETWORK_ID: 'undeployed' })).toBe(
      'Midnight undeployed (local devnet) · testnet only',
    );
    expect(describeMidnightNetwork({ NEXT_PUBLIC_MIDNIGHT_NETWORK_ID: 'preview' })).toMatch(
      /^Midnight preview · testnet only$/,
    );
  });
});
