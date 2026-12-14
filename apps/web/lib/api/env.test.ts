import { describe, expect, it } from 'vitest';

import { apiEnvSource } from './env';

describe('apiEnvSource', () => {
  it('passes a complete local env through untouched', () => {
    const env = {
      APP_ENV: 'local',
      APP_BASE_URL: 'http://localhost:3000',
      DATABASE_URL: 'postgres://u:p@localhost:5432/veilcommerce',
    };
    expect(apiEnvSource(env)).toEqual(env);
  });

  it('derives APP_ENV and APP_BASE_URL on Vercel when the project did not set them', () => {
    const out = apiEnvSource({
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      VERCEL_URL: 'midnight-shopify-abc.vercel.app',
      DATABASE_URL: 'postgres://u:p@db.example/veil',
    });
    expect(out['APP_ENV']).toBe('sandbox');
    expect(out['NEXT_PUBLIC_APP_ENV']).toBe('sandbox');
    expect(out['APP_BASE_URL']).toBe('https://midnight-shopify-abc.vercel.app');
  });

  it('prefers the inlined public base URL over the deployment URL, and project values over both', () => {
    const vercel = { VERCEL: '1', VERCEL_ENV: 'production', VERCEL_URL: 'deploy-123.vercel.app' };
    expect(
      apiEnvSource(vercel, { inlinedPublicAppBaseUrl: 'https://shop.example' })['APP_BASE_URL'],
    ).toBe('https://shop.example');
    expect(
      apiEnvSource(
        { ...vercel, APP_BASE_URL: 'https://project.example', APP_ENV: 'production' },
        { inlinedPublicAppBaseUrl: 'https://shop.example' },
      ),
    ).toEqual(
      expect.objectContaining({ APP_BASE_URL: 'https://project.example', APP_ENV: 'production' }),
    );
  });

  it('adds nothing outside Vercel when APP_BASE_URL is missing and no public value exists', () => {
    const out = apiEnvSource({ DATABASE_URL: 'postgres://u:p@localhost/veil' });
    expect(out).not.toHaveProperty('APP_BASE_URL');
    expect(out).not.toHaveProperty('APP_ENV');
  });
});
