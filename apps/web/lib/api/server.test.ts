import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getApi: vi.fn(),
  headers: vi.fn(),
  cookies: vi.fn(),
}));

vi.mock('./instance', () => ({ getApi: mocks.getApi }));
vi.mock('next/headers', () => ({ headers: mocks.headers, cookies: mocks.cookies }));

import {
  apiCall,
  applySetCookies,
  browserOriginHeaders,
  parseSetCookie,
  toResponseCookie,
} from './server';

/** Exact strings `@fastify/cookie` emits for the API's session cookie (plugins/session.ts). */
const TOKEN = 'T'.repeat(43);
const ISSUE_LOCAL = `vc_session=${TOKEN}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax`;
const ISSUE_SECURE = `vc_session=${TOKEN}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax`;
const CLEAR =
  'vc_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax';

describe('parseSetCookie', () => {
  it('parses the local (plain http) session cookie', () => {
    expect(parseSetCookie(ISSUE_LOCAL)).toEqual({
      name: 'vc_session',
      value: TOKEN,
      maxAge: 2592000,
      path: '/',
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
    });
  });

  it('parses the Secure variant', () => {
    expect(parseSetCookie(ISSUE_SECURE)).toEqual(
      expect.objectContaining({ secure: true, sameSite: 'lax' }),
    );
  });

  it('parses the logout form: empty value, Max-Age=0 and an Expires date in 1970', () => {
    const parsed = parseSetCookie(CLEAR);
    expect(parsed).toEqual(
      expect.objectContaining({
        name: 'vc_session',
        value: '',
        maxAge: 0,
        path: '/',
        httpOnly: true,
        secure: true,
      }),
    );
    expect(parsed?.expires?.getTime()).toBe(0);
  });

  it('ignores unknown attributes and malformed numbers, and rejects headers without a pair', () => {
    expect(parseSetCookie('a=b; Max-Age=soon; Priority=High; SameSite=Weird')).toEqual({
      name: 'a',
      value: 'b',
      httpOnly: false,
      secure: false,
    });
    expect(parseSetCookie('')).toBeUndefined();
    expect(parseSetCookie('=value')).toBeUndefined();
    expect(parseSetCookie('novalue')).toBeUndefined();
  });

  it('builds a cookies().set() argument without undefined keys', () => {
    expect(toResponseCookie(parseSetCookie(ISSUE_LOCAL)!)).toEqual({
      name: 'vc_session',
      value: TOKEN,
      httpOnly: true,
      secure: false,
      maxAge: 2592000,
      path: '/',
      sameSite: 'lax',
    });
  });
});

interface FakeInjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

interface InjectOptions {
  method: string;
  url: string;
  headers: Record<string, string>;
  payload?: string;
  remoteAddress?: string;
}

function fakeApp(
  reply: FakeInjectResponse,
  env: { TRUST_PROXY?: boolean | string[] } = { TRUST_PROXY: false },
) {
  const inject = vi.fn<(options: unknown) => Promise<FakeInjectResponse>>(async () => reply);
  mocks.getApi.mockResolvedValue({
    env: { APP_BASE_URL: 'http://localhost:3000', TRUST_PROXY: false, ...env },
    inject,
  });
  return inject;
}

function injectOptions(inject: ReturnType<typeof fakeApp>, call = 0): InjectOptions {
  return inject.mock.calls[call]![0] as unknown as InjectOptions;
}

describe('apiCall', () => {
  beforeEach(() => {
    mocks.getApi.mockReset();
    mocks.headers.mockReset();
    mocks.cookies.mockReset();
    vi.stubEnv('VERCEL', '');
    mocks.headers.mockResolvedValue(
      new Headers({
        cookie: `vc_session=${TOKEN}`,
        'x-forwarded-for': '203.0.113.9',
        'user-agent': 'test',
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('forwards the cookie, sets origin and content-type, never forwards x-forwarded-for as a header', async () => {
    const inject = fakeApp({
      statusCode: 201,
      headers: { 'content-type': 'application/json', 'set-cookie': ISSUE_LOCAL },
      body: JSON.stringify({ user: { id: 'u1', email: 'a@example.com' } }),
    });

    const result = await apiCall<{ user: { id: string } }>('/v1/auth/register', {
      method: 'POST',
      body: { email: 'a@example.com', password: 'correct horse battery' },
    });

    expect(inject).toHaveBeenCalledTimes(1);
    const options = injectOptions(inject);
    expect(options.method).toBe('POST');
    expect(options.url).toBe('/v1/auth/register');
    expect(options.headers['cookie']).toBe(`vc_session=${TOKEN}`);
    expect(options.headers['origin']).toBe('http://localhost:3000');
    expect(options.headers['content-type']).toBe('application/json');
    expect(options.headers).not.toHaveProperty('x-forwarded-for');
    expect(options.headers).not.toHaveProperty('user-agent');
    // TRUST_PROXY=false and not on Vercel: the forwarded address is untrusted and not used.
    expect(options).not.toHaveProperty('remoteAddress');
    expect(options.payload).toBe(
      JSON.stringify({ email: 'a@example.com', password: 'correct horse battery' }),
    );

    expect(result).toEqual({
      ok: true,
      status: 201,
      data: { user: { id: 'u1', email: 'a@example.com' } },
      setCookies: [ISSUE_LOCAL],
    });
  });

  it('keys each in-process call by its own client IP when TRUST_PROXY names a proxy', async () => {
    const inject = fakeApp({ statusCode: 200, headers: {}, body: '{}' }, { TRUST_PROXY: true });
    mocks.headers.mockResolvedValueOnce(new Headers({ 'x-forwarded-for': '198.51.100.1' }));
    await apiCall('/v1/auth/me');
    mocks.headers.mockResolvedValueOnce(
      new Headers({ 'x-forwarded-for': '198.51.100.2, 10.0.0.1' }),
    );
    await apiCall('/v1/auth/me');

    expect(injectOptions(inject, 0).remoteAddress).toBe('198.51.100.1');
    expect(injectOptions(inject, 1).remoteAddress).toBe('198.51.100.2');
    expect(injectOptions(inject, 0).headers).not.toHaveProperty('x-forwarded-for');
  });

  it('trusts the platform headers on Vercel regardless of TRUST_PROXY', async () => {
    vi.stubEnv('VERCEL', '1');
    const inject = fakeApp({ statusCode: 200, headers: {}, body: '{}' }, { TRUST_PROXY: false });
    mocks.headers.mockResolvedValueOnce(new Headers({ 'x-real-ip': '203.0.113.77' }));
    await apiCall('/v1/auth/me');
    mocks.headers.mockResolvedValueOnce(new Headers({ 'x-forwarded-for': '203.0.113.78' }));
    await apiCall('/v1/auth/me');
    expect(injectOptions(inject, 0).remoteAddress).toBe('203.0.113.77');
    expect(injectOptions(inject, 1).remoteAddress).toBe('203.0.113.78');
  });

  it("forwards the browser's origin and sec-fetch-site when present", async () => {
    const inject = fakeApp({ statusCode: 200, headers: {}, body: '{}' });
    mocks.headers.mockResolvedValueOnce(
      new Headers({
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
        cookie: `vc_session=${TOKEN}`,
      }),
    );
    await apiCall('/v1/stores', { method: 'POST', body: {} });
    const options = injectOptions(inject);
    // The CSRF guard, not this helper, decides what happens to a cross-site mutation.
    expect(options.headers['origin']).toBe('https://evil.example');
    expect(options.headers['sec-fetch-site']).toBe('cross-site');

    mocks.headers.mockResolvedValueOnce(new Headers({ 'sec-fetch-site': 'same-origin' }));
    await apiCall('/v1/stores', { method: 'POST', body: {} });
    expect(injectOptions(inject, 1).headers).not.toHaveProperty('origin');
    expect(injectOptions(inject, 1).headers['sec-fetch-site']).toBe('same-origin');
  });

  it('falls back to origin: APP_BASE_URL only when the request carried neither header', () => {
    const appBaseUrl = 'http://localhost:3000';
    expect(browserOriginHeaders({ origin: null, secFetchSite: null, appBaseUrl })).toEqual({
      origin: appBaseUrl,
    });
    expect(browserOriginHeaders({ origin: '', secFetchSite: '', appBaseUrl })).toEqual({
      origin: appBaseUrl,
    });
    expect(
      browserOriginHeaders({ origin: 'http://localhost:3000', secFetchSite: null, appBaseUrl }),
    ).toEqual({ origin: 'http://localhost:3000' });
    expect(browserOriginHeaders({ origin: null, secFetchSite: 'none', appBaseUrl })).toEqual({
      'sec-fetch-site': 'none',
    });
  });

  it('sends no content-type and no payload for a GET without a body', async () => {
    const inject = fakeApp({ statusCode: 200, headers: {}, body: '{"items":[]}' });
    mocks.headers.mockResolvedValue(new Headers());
    const result = await apiCall<{ items: unknown[] }>('/v1/stores');
    const options = inject.mock.calls[0]![0] as unknown as { headers: Record<string, string> };
    expect(options.headers).not.toHaveProperty('content-type');
    expect(options.headers).not.toHaveProperty('cookie');
    expect(options).not.toHaveProperty('payload');
    expect(result).toEqual({ ok: true, status: 200, data: { items: [] }, setCookies: [] });
  });

  it('returns the API error envelope and collects several set-cookie values', async () => {
    fakeApp({
      statusCode: 409,
      headers: { 'set-cookie': [ISSUE_LOCAL, 'other=1; Path=/'] },
      body: JSON.stringify({
        error: {
          code: 'CONFLICT',
          message: 'email is already taken',
          requestId: 'r1',
          details: { field: 'email' },
        },
      }),
    });
    const result = await apiCall('/v1/auth/register', { method: 'POST', body: {} });
    expect(result).toEqual({
      ok: false,
      status: 409,
      error: {
        code: 'CONFLICT',
        message: 'email is already taken',
        requestId: 'r1',
        details: { field: 'email' },
      },
      setCookies: [ISSUE_LOCAL, 'other=1; Path=/'],
    });
  });

  it('treats a 204 as success with undefined data', async () => {
    fakeApp({ statusCode: 204, headers: { 'set-cookie': CLEAR }, body: '' });
    const result = await apiCall<void>('/v1/auth/logout', { method: 'POST' });
    expect(result).toEqual({ ok: true, status: 204, data: undefined, setCookies: [CLEAR] });
  });

  it('synthesises an envelope for a non-JSON error body', async () => {
    fakeApp({ statusCode: 502, headers: { 'x-request-id': 'r2' }, body: 'Bad Gateway' });
    const result = await apiCall('/v1/meta');
    expect(result).toEqual({
      ok: false,
      status: 502,
      error: { code: 'INTERNAL', message: 'API responded with status 502', requestId: 'r2' },
      setCookies: [],
    });
  });

  it('answers 503 UPSTREAM_UNAVAILABLE when the instance cannot be built', async () => {
    mocks.getApi.mockRejectedValue(new Error('boom'));
    const result = await apiCall('/v1/meta');
    expect(result).toEqual({
      ok: false,
      status: 503,
      error: { code: 'UPSTREAM_UNAVAILABLE', message: 'API unavailable', requestId: 'n/a' },
      setCookies: [],
    });
  });
});

describe('applySetCookies', () => {
  it('writes each parsed header through cookies().set and skips unparsable ones', async () => {
    const set = vi.fn();
    mocks.cookies.mockResolvedValue({ set });
    await applySetCookies([ISSUE_LOCAL, 'garbage', CLEAR]);
    expect(set).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenNthCalledWith(1, {
      name: 'vc_session',
      value: TOKEN,
      httpOnly: true,
      secure: false,
      maxAge: 2592000,
      path: '/',
      sameSite: 'lax',
    });
    expect(set).toHaveBeenNthCalledWith(2, {
      name: 'vc_session',
      value: '',
      httpOnly: true,
      secure: true,
      maxAge: 0,
      expires: new Date(0),
      path: '/',
      sameSite: 'lax',
    });
  });

  it('does not touch the cookie jar when there is nothing to apply', async () => {
    mocks.cookies.mockReset();
    await applySetCookies([]);
    expect(mocks.cookies).not.toHaveBeenCalled();
  });
});
