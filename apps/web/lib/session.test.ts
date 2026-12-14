import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiCall: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('./api/server', () => ({ apiCall: mocks.apiCall }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));

import {
  afterLoginPath,
  getCurrentUser,
  loginPath,
  requireUser,
  safeNextPath,
  sessionLookupFailure,
} from './session';

describe('safeNextPath', () => {
  it('accepts same-origin absolute paths', () => {
    expect(safeNextPath('/dashboard')).toBe('/dashboard');
    expect(safeNextPath('/dashboard/stores/new?from=home#top')).toBe(
      '/dashboard/stores/new?from=home#top',
    );
    expect(safeNextPath('/')).toBe('/');
  });

  it('rejects anything that could leave the origin or is not a string', () => {
    for (const bad of [
      undefined,
      null,
      42,
      ['/dashboard'],
      '',
      'dashboard',
      '//evil.example/',
      '/\\evil.example',
      'https://evil.example/',
      'javascript:alert(1)',
      '/dash\r\nSet-Cookie: x=1',
      '/'.padEnd(3000, 'a'),
      // U+2028 (LINE SEPARATOR): not a control char, but Node refuses it in a Location header
      // (ERR_INVALID_CHAR), which turned `?next=/%E2%80%A8evil` into a 500 on redirect.
      '/ evil',
      '/café',
      '/with space',
      '/tab\there',
    ]) {
      expect(safeNextPath(bad)).toBeUndefined();
    }
  });

  it('builds the login redirect and the post-login destination', () => {
    expect(loginPath()).toBe('/login');
    expect(loginPath('/dashboard')).toBe('/login?next=%2Fdashboard');
    expect(afterLoginPath('/dashboard/x')).toBe('/dashboard/x');
    expect(afterLoginPath('//evil.example')).toBe('/dashboard');
    expect(afterLoginPath(undefined)).toBe('/dashboard');
  });
});

const ME = {
  user: { id: 'u1', email: 'a@example.com', createdAt: '2026-12-12T00:00:00.000Z' },
  orgs: [{ id: 'o1', name: 'A', role: 'owner' }],
};

describe('getCurrentUser / requireUser', () => {
  beforeEach(() => {
    mocks.apiCall.mockReset();
    mocks.redirect.mockClear();
  });

  it('returns the MeDto on 200 and null on 401', async () => {
    mocks.apiCall.mockResolvedValueOnce({ ok: true, status: 200, data: ME, setCookies: [] });
    // React `cache` memoises per request scope; outside React each call runs, which is what we want here.
    await expect(getCurrentUser()).resolves.toEqual(ME);
    mocks.apiCall.mockResolvedValueOnce({
      ok: false,
      status: 401,
      error: { code: 'UNAUTHENTICATED', message: 'Unauthenticated', requestId: 'r' },
      setCookies: [],
    });
    await expect(getCurrentUser()).resolves.toBeNull();
    expect(mocks.apiCall).toHaveBeenCalledWith('/v1/auth/me');
  });

  it('throws on other failures instead of pretending the visitor is signed out', async () => {
    mocks.apiCall.mockResolvedValue({
      ok: false,
      status: 503,
      error: { code: 'UPSTREAM_UNAVAILABLE', message: 'API unavailable', requestId: 'r' },
      setCookies: [],
    });
    await expect(getCurrentUser()).rejects.toThrow(/UPSTREAM_UNAVAILABLE/);
    await expect(getCurrentUser()).rejects.toThrow(/unavailable/i);
  });

  it('throws a clear message on 429 instead of treating the visitor as signed out', async () => {
    mocks.apiCall.mockResolvedValue({
      ok: false,
      status: 429,
      error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded', requestId: 'r9' },
      setCookies: [],
    });
    await expect(getCurrentUser()).rejects.toThrow(/rate limited/i);
    await expect(getCurrentUser()).rejects.toThrow(/RATE_LIMITED \(status 429, request r9\)/);
    expect(sessionLookupFailure(500, 'INTERNAL', 'r')).toBe(
      'GET /v1/auth/me failed: INTERNAL (status 500, request r)',
    );
  });

  it('redirects anonymous visitors to /login with a safe next, dropping unsafe ones', async () => {
    const unauthenticated = {
      ok: false,
      status: 401,
      error: { code: 'UNAUTHENTICATED', message: 'Unauthenticated', requestId: 'r' },
      setCookies: [],
    };
    mocks.apiCall.mockResolvedValue(unauthenticated);
    await expect(requireUser('/dashboard')).rejects.toThrow(
      'NEXT_REDIRECT /login?next=%2Fdashboard',
    );
    await expect(requireUser('//evil.example')).rejects.toThrow('NEXT_REDIRECT /login');
    expect(mocks.redirect).toHaveBeenLastCalledWith('/login');
  });

  it('returns the user when signed in', async () => {
    mocks.apiCall.mockResolvedValue({ ok: true, status: 200, data: ME, setCookies: [] });
    await expect(requireUser('/dashboard')).resolves.toEqual(ME);
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
