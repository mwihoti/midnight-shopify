import { describe, expect, it } from 'vitest';

import {
  applyVercelDefaults,
  deriveVercelDefaults,
  isVercel,
  vercelDeploymentUrl,
} from './vercel-env';

describe('vercel-env', () => {
  it('does nothing outside Vercel', () => {
    expect(isVercel({})).toBe(false);
    expect(deriveVercelDefaults({ CI: '1' })).toEqual({});
    const env: Record<string, string | undefined> = { CI: 'true' };
    expect(applyVercelDefaults(env)).toEqual([]);
    expect(env).toEqual({ CI: 'true' });
  });

  it('derives the base URL from the production URL on production deployments', () => {
    const env = {
      VERCEL: '1',
      VERCEL_ENV: 'production',
      VERCEL_PROJECT_PRODUCTION_URL: 'shop.example.com',
      VERCEL_BRANCH_URL: 'shop-git-main-acme.vercel.app',
      VERCEL_URL: 'shop-abc123-acme.vercel.app',
    };
    expect(vercelDeploymentUrl(env)).toBe('https://shop.example.com');
    expect(deriveVercelDefaults(env)).toEqual({
      NEXT_PUBLIC_APP_BASE_URL: 'https://shop.example.com',
      NEXT_PUBLIC_APP_ENV: 'sandbox',
      APP_ENV: 'sandbox',
    });
  });

  it('prefers the branch URL, then the deployment URL, on previews', () => {
    expect(
      vercelDeploymentUrl({
        VERCEL: '1',
        VERCEL_ENV: 'preview',
        VERCEL_PROJECT_PRODUCTION_URL: 'shop.example.com',
        VERCEL_BRANCH_URL: 'shop-git-feat-acme.vercel.app',
        VERCEL_URL: 'shop-abc123-acme.vercel.app',
      }),
    ).toBe('https://shop-git-feat-acme.vercel.app');
    expect(vercelDeploymentUrl({ VERCEL: '1', VERCEL_URL: 'shop-abc123-acme.vercel.app' })).toBe(
      'https://shop-abc123-acme.vercel.app',
    );
    expect(vercelDeploymentUrl({ VERCEL: '1' })).toBeUndefined();
  });

  it('never overrides values the operator set in the Vercel project', () => {
    const env: Record<string, string | undefined> = {
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      VERCEL_URL: 'x.vercel.app',
      NEXT_PUBLIC_APP_BASE_URL: 'https://custom.example.com',
      NEXT_PUBLIC_APP_ENV: 'local',
      APP_ENV: 'local',
    };
    expect(applyVercelDefaults(env)).toEqual([]);
    expect(env.NEXT_PUBLIC_APP_BASE_URL).toBe('https://custom.example.com');
    expect(env.NEXT_PUBLIC_APP_ENV).toBe('local');
  });

  it('defaults a public Vercel URL to sandbox so /dev routes stay off', () => {
    const env: Record<string, string | undefined> = { VERCEL: '1', VERCEL_URL: 'x.vercel.app' };
    expect(applyVercelDefaults(env).sort()).toEqual(
      ['APP_ENV', 'NEXT_PUBLIC_APP_BASE_URL', 'NEXT_PUBLIC_APP_ENV'].sort(),
    );
    expect(env.NEXT_PUBLIC_APP_ENV).toBe('sandbox');
    expect(env.APP_ENV).toBe('sandbox');
    expect(env.NEXT_PUBLIC_APP_BASE_URL).toBe('https://x.vercel.app');
  });
});
