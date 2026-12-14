import { describe, expect, it } from 'vitest';

import { DEFAULT_API_BASE_PATH, apiBasePath, apiUrl } from './client';

describe('apiBasePath', () => {
  it('defaults to the same-origin /api path when NEXT_PUBLIC_API_BASE_URL is absent or blank', () => {
    expect(apiBasePath(undefined)).toBe(DEFAULT_API_BASE_PATH);
    expect(apiBasePath('')).toBe('/api');
    expect(apiBasePath('   ')).toBe('/api');
  });

  it('uses the configured origin without a trailing slash', () => {
    expect(apiBasePath('http://localhost:4000')).toBe('http://localhost:4000');
    expect(apiBasePath('https://api.example/')).toBe('https://api.example');
  });

  it('joins paths onto the base', () => {
    expect(apiUrl('/v1/meta', '/api')).toBe('/api/v1/meta');
    expect(apiUrl('v1/meta', 'http://localhost:4000')).toBe('http://localhost:4000/v1/meta');
  });
});
