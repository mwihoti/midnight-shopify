import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { API_VERSION_PREFIX } from '../routes/v1/index.js';
import { UPLOAD_SINK_ROUTE_PATH } from '../routes/v1/uploads.js';

import { CSRF_EXEMPT_ROUTES, csrfVerdict, registerCsrfGuard } from './csrf.js';
import { SESSION_COOKIE } from './session.js';

const APP = 'https://shop.example.com';
const APP_ORIGIN = new URL(APP).origin;

describe('csrfVerdict (decision matrix from the file header)', () => {
  const base = {
    method: 'POST',
    hasSessionCookie: true,
    secFetchSite: undefined,
    origin: undefined,
    referer: undefined,
    appOrigin: APP_ORIGIN,
  };

  it.each(['GET', 'HEAD', 'OPTIONS'])('%s is never guarded', (method) => {
    expect(csrfVerdict({ ...base, method, origin: 'https://evil.example' })).toBe('allow');
  });

  describe('without the cookie (register / login: login-CSRF rows)', () => {
    const noCookie = { ...base, hasSessionCookie: false };

    it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'post'])(
      '%s with neither browser header is allowed (curl, server-to-server)',
      (method) => {
        expect(csrfVerdict({ ...noCookie, method })).toBe('allow');
        // Referer alone is never consulted on the cookie-less path.
        expect(csrfVerdict({ ...noCookie, method, referer: 'https://evil.example/' })).toBe(
          'allow',
        );
      },
    );

    it('rejects a browser that declares itself cross-site or same-site, whatever the Origin', () => {
      expect(csrfVerdict({ ...noCookie, secFetchSite: 'cross-site' })).toBe('reject');
      expect(
        csrfVerdict({ ...noCookie, secFetchSite: 'cross-site', origin: 'https://evil.example' }),
      ).toBe('reject');
      // A matching Origin does not rescue a cross-site fetch-site (browsers never send that pair).
      expect(csrfVerdict({ ...noCookie, secFetchSite: 'cross-site', origin: APP_ORIGIN })).toBe(
        'reject',
      );
      expect(csrfVerdict({ ...noCookie, secFetchSite: 'same-site' })).toBe('reject');
    });

    it('rejects a foreign Origin (the register / login form-post attack) and allows the app Origin', () => {
      expect(csrfVerdict({ ...noCookie, origin: 'https://evil.example' })).toBe('reject');
      expect(csrfVerdict({ ...noCookie, origin: 'null' })).toBe('reject');
      expect(csrfVerdict({ ...noCookie, origin: 'http://shop.example.com' })).toBe('reject');
      expect(csrfVerdict({ ...noCookie, origin: APP_ORIGIN })).toBe('allow');
      expect(csrfVerdict({ ...noCookie, secFetchSite: 'same-origin', origin: APP_ORIGIN })).toBe(
        'allow',
      );
      expect(csrfVerdict({ ...noCookie, secFetchSite: 'none' })).toBe('allow');
      // Same-origin fetch-site with a foreign Origin is contradictory: refuse.
      expect(
        csrfVerdict({ ...noCookie, secFetchSite: 'same-origin', origin: 'https://evil.example' }),
      ).toBe('reject');
    });
  });

  it('allows Sec-Fetch-Site same-origin / none regardless of Origin', () => {
    expect(csrfVerdict({ ...base, secFetchSite: 'same-origin' })).toBe('allow');
    expect(csrfVerdict({ ...base, secFetchSite: 'none' })).toBe('allow');
    expect(csrfVerdict({ ...base, secFetchSite: 'Same-Origin' })).toBe('allow');
  });

  it('falls through to Origin for cross-site / same-site / absent Sec-Fetch-Site', () => {
    expect(csrfVerdict({ ...base, secFetchSite: 'cross-site', origin: APP_ORIGIN })).toBe('allow');
    expect(
      csrfVerdict({ ...base, secFetchSite: 'same-site', origin: 'https://evil.example' }),
    ).toBe('reject');
    expect(csrfVerdict({ ...base, origin: APP_ORIGIN })).toBe('allow');
    expect(csrfVerdict({ ...base, origin: 'https://evil.example' })).toBe('reject');
    expect(csrfVerdict({ ...base, origin: 'null' })).toBe('reject');
    // Same host, different scheme or port is a different origin.
    expect(csrfVerdict({ ...base, origin: 'http://shop.example.com' })).toBe('reject');
    expect(csrfVerdict({ ...base, origin: 'https://shop.example.com:8443' })).toBe('reject');
  });

  it('uses the Referer origin only when Origin is absent', () => {
    expect(csrfVerdict({ ...base, referer: `${APP}/dashboard/stores/new?x=1` })).toBe('allow');
    expect(csrfVerdict({ ...base, referer: 'https://evil.example/page' })).toBe('reject');
    expect(csrfVerdict({ ...base, referer: 'not a url' })).toBe('reject');
    // A matching Referer does not rescue a foreign Origin.
    expect(csrfVerdict({ ...base, origin: 'https://evil.example', referer: `${APP}/` })).toBe(
      'reject',
    );
  });

  it('rejects when nothing identifies the initiator', () => {
    expect(csrfVerdict(base)).toBe('reject');
  });

  describe('the explicit exemption (M2 design §7.3)', () => {
    it('contains exactly the development upload sink, by its route template', () => {
      expect([...CSRF_EXEMPT_ROUTES]).toEqual([`${API_VERSION_PREFIX}${UPLOAD_SINK_ROUTE_PATH}`]);
      // Pinned literally: the set is matched against `request.routeOptions.url`, so a drift in the
      // route path would silently stop exempting the sink (or, worse, exempt nothing).
      expect([...CSRF_EXEMPT_ROUTES]).toEqual(['/v1/uploads/:token']);
    });

    it('allows the exempt route even with a cookie and no initiator header at all', () => {
      // The same request on any other route is a refusal (the row above); the sink is cookie-less
      // by design - the HMAC token is its credential - so there is no ambient authority to borrow.
      expect(csrfVerdict({ ...base, route: '/v1/uploads/:token' })).toBe('allow');
      expect(
        csrfVerdict({
          ...base,
          method: 'PUT',
          route: '/v1/uploads/:token',
          origin: 'https://evil.example',
        }),
      ).toBe('allow');
    });

    it('does not exempt a path that merely looks like the sink', () => {
      // Matching is on the TEMPLATE, never on the request path, so no pattern can widen the set.
      expect(csrfVerdict({ ...base, route: '/v1/uploads/:token/extra' })).toBe('reject');
      expect(csrfVerdict({ ...base, route: '/v1/uploads' })).toBe('reject');
      expect(csrfVerdict({ ...base, route: '/v1/stores/:id/products/:productId/assets' })).toBe(
        'reject',
      );
    });
  });
});

describe('registerCsrfGuard (onRequest hook on a bare Fastify instance)', () => {
  const app = Fastify({ logger: false });

  beforeAll(async () => {
    await app.register(cookie);
    registerCsrfGuard(app, { appBaseUrl: APP });
    app.setErrorHandler((error: Error & { code?: string; details?: unknown }, _request, reply) =>
      reply.status(403).send({ code: error.code, details: error.details }),
    );
    app.post('/mutate', async () => ({ ok: true }));
    app.get('/read', async () => ({ ok: true }));
    // Same template as the real sink, so the hook's `request.routeOptions.url` lookup is exercised.
    app.put('/v1/uploads/:token', async () => ({ ok: true }));
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  const withCookie = { [SESSION_COOKIE]: 'x'.repeat(43) };

  it('allows same-origin browsers and server callers that send the app Origin', async () => {
    const browser = await app.inject({
      method: 'POST',
      url: '/mutate',
      cookies: withCookie,
      headers: { 'sec-fetch-site': 'same-origin' },
    });
    expect(browser.statusCode).toBe(200);
    const server = await app.inject({
      method: 'POST',
      url: '/mutate',
      cookies: withCookie,
      headers: { origin: APP },
    });
    expect(server.statusCode).toBe(200);
  });

  it('rejects cross-site and header-less cookie mutations with FORBIDDEN reason csrf', async () => {
    const crossSite = await app.inject({
      method: 'POST',
      url: '/mutate',
      cookies: withCookie,
      headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' },
    });
    expect(crossSite.statusCode).toBe(403);
    expect(crossSite.json()).toEqual({ code: 'FORBIDDEN', details: { reason: 'csrf' } });

    const bare = await app.inject({ method: 'POST', url: '/mutate', cookies: withCookie });
    expect(bare.statusCode).toBe(403);
  });

  it('cookie-less mutations: cross-site browsers are refused (login CSRF), header-less clients pass', async () => {
    const crossSiteOrigin = await app.inject({
      method: 'POST',
      url: '/mutate',
      headers: { origin: 'https://evil.example' },
    });
    expect(crossSiteOrigin.statusCode).toBe(403);
    expect(crossSiteOrigin.json()).toEqual({ code: 'FORBIDDEN', details: { reason: 'csrf' } });
    const crossSiteFetch = await app.inject({
      method: 'POST',
      url: '/mutate',
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(crossSiteFetch.statusCode).toBe(403);

    const headerless = await app.inject({ method: 'POST', url: '/mutate' });
    expect(headerless.statusCode).toBe(200);
    const sameOrigin = await app.inject({
      method: 'POST',
      url: '/mutate',
      headers: { origin: APP, 'sec-fetch-site': 'same-origin' },
    });
    expect(sameOrigin.statusCode).toBe(200);
  });

  it('lets the exempt sink route through where the same shape is refused elsewhere', async () => {
    const sink = await app.inject({
      method: 'PUT',
      url: '/v1/uploads/sink-token',
      cookies: withCookie,
    });
    expect(sink.statusCode).toBe(200);
    // Identical request, non-exempt route: refused. The exemption is the only difference.
    const guarded = await app.inject({ method: 'POST', url: '/mutate', cookies: withCookie });
    expect(guarded.statusCode).toBe(403);
    // A cross-site browser cannot reach the sink's credential either way, but the route still does
    // not consult `Origin`: the token is the credential.
    const crossSite = await app.inject({
      method: 'PUT',
      url: '/v1/uploads/sink-token',
      cookies: withCookie,
      headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' },
    });
    expect(crossSite.statusCode).toBe(200);
  });

  it('leaves reads alone', async () => {
    const read = await app.inject({
      method: 'GET',
      url: '/read',
      cookies: withCookie,
      headers: { origin: 'https://evil.example' },
    });
    expect(read.statusCode).toBe(200);
  });
});
