import { EnvValidationError, loadApiEnv, ProductionMoneyGuardError } from '@veilcommerce/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SESSION_COOKIE } from './plugins/session.js';
import { type ApiServer, type BuildServerOptions, buildServer } from './server.js';
import { failingProbe, okProbes, stubDb, testEnv } from './test-env.js';

const ORIGIN = 'http://localhost:3000';

/** A server with a stub database: these tests never reach Postgres (login check skipped). */
function unitServer(
  overrides: Record<string, string> = {},
  options: Partial<BuildServerOptions> = {},
): Promise<ApiServer> {
  return buildServer({
    env: testEnv({ APP_BASE_URL: ORIGIN, ...overrides }),
    db: stubDb(),
    skipLoginCheck: true,
    probes: okProbes,
    ...options,
  });
}

let app: ApiServer;

beforeAll(async () => {
  app = await unitServer();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('environment validation', () => {
  it('boots from the .env.example placeholders', () => {
    expect(app.env.APP_ENV).toBe('local');
    expect(app.env.PAYMENT_PROVIDER).toBe('fake');
    expect(app.env.MIDNIGHT_NETWORK_ID).toBe('undeployed');
    expect(app.env.SESSION_TTL_HOURS).toBe(720);
  });

  it('loadApiEnv aggregates every missing/invalid variable into one readable failure', () => {
    let error: unknown;
    try {
      loadApiEnv({ NODE_ENV: 'test', APP_BASE_URL: 'not-a-url' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(EnvValidationError);
    const failure = error as EnvValidationError;
    expect(failure.scope).toBe('api');
    const paths = failure.issues.map((issue) => issue.path);
    expect(paths).toEqual(expect.arrayContaining(['APP_BASE_URL', 'DATABASE_URL']));
    // The API env is deliberately narrow: no Redis, R2, payments or Midnight node settings.
    expect(paths).not.toContain('REDIS_URL');
    expect(paths).not.toContain('PAYMENT_API_KEY');
    expect(failure.message).toMatch(/Invalid api environment \(\d+ problems?\)/);
    expect(failure.message).toContain('DATABASE_URL: missing required variable');
  });

  it('refuses a mainnet network id outside an armed production deployment', () => {
    expect(() => testEnv({ MIDNIGHT_NETWORK_ID: 'mainnet' })).toThrow(ProductionMoneyGuardError);
  });
});

describe('GET /health', () => {
  it('returns 200 liveness without touching dependencies', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      service: 'api',
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      uptimeSeconds: expect.any(Number),
    });
  });

  it('sets security headers and a request id', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('echoes a well-formed upstream x-request-id and ignores junk', async () => {
    const good = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': 'trace-abc.123' },
    });
    expect(good.headers['x-request-id']).toBe('trace-abc.123');
    const bad = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': 'nope <script>' },
    });
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('exposes rate limit headers', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.headers['x-ratelimit-limit']).toBe('120');
    expect(Number(response.headers['x-ratelimit-remaining'])).toBeLessThan(120);
    expect(response.headers['x-ratelimit-reset']).toBeDefined();
  });
});

describe('GET /ready', () => {
  it('reports per-dependency status and 200 when everything answers', async () => {
    const response = await app.inject({ method: 'GET', url: '/ready' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.status).toBe('ok');
    expect(body.checks.db).toEqual({ status: 'ok', latencyMs: expect.any(Number) });
    expect(body.checks.redis).toEqual({ status: 'ok', latencyMs: expect.any(Number) });
    expect(body.checks.process).toEqual({ status: 'ok', underPressure: false });
  });

  it('returns 503 with the failing dependency named when one probe fails', async () => {
    const degraded = await unitServer(
      {},
      { probes: { db: okProbes.db, redis: failingProbe('ECONNREFUSED') } },
    );
    try {
      const response = await degraded.inject({ method: 'GET', url: '/ready' });
      expect(response.statusCode).toBe(503);
      const body = response.json();
      expect(body.status).toBe('degraded');
      expect(body.checks.db.status).toBe('ok');
      expect(body.checks.redis).toEqual({
        status: 'error',
        latencyMs: expect.any(Number),
        error: 'ECONNREFUSED',
      });
    } finally {
      await degraded.close();
    }
  });

  it('reports redis "not-configured" (still 200) when REDIS_URL is unset and no probe is given', async () => {
    const noRedis = await unitServer({ REDIS_URL: '' }, { probes: { db: okProbes.db } });
    try {
      expect(noRedis.env.REDIS_URL).toBeUndefined();
      const response = await noRedis.inject({ method: 'GET', url: '/ready' });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.status).toBe('ok');
      expect(body.checks.redis).toBe('not-configured');
    } finally {
      await noRedis.close();
    }
  });
});

describe('GET /v1/meta', () => {
  it('returns the meta envelope and labels the fake adapter as simulation', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/meta' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      environment: 'local',
      midnightNetworkId: 'undeployed',
      simulation: true,
    });
  });
});

describe('session-protected routes without a session (no database needed)', () => {
  it.each([
    ['GET', '/v1/auth/me'],
    ['POST', '/v1/auth/logout'],
    ['GET', '/v1/stores'],
    ['POST', '/v1/stores'],
    ['GET', '/v1/stores/00000000-0000-4000-8000-000000000000'],
    ['PATCH', '/v1/stores/00000000-0000-4000-8000-000000000000'],
  ] as const)('%s %s answers 401 UNAUTHENTICATED', async (method, url) => {
    const response = await app.inject({
      method,
      url,
      ...(method === 'GET' ? {} : { payload: { name: 'x', slug: 'valid-slug' } }),
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: {
        code: 'UNAUTHENTICATED',
        message: 'Authentication required',
        requestId: response.headers['x-request-id'],
      },
    });
  });

  it('ignores a cookie that does not have the shape of a session token (no lookup, 401)', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      cookies: { [SESSION_COOKIE]: 'definitely-not-a-token' },
    });
    // The stub db would turn a lookup into a 500; a 401 proves the garbage cookie never reached it.
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('UNAUTHENTICATED');
  });

  it('validates the register body before touching the database', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: { email: 'not-an-email', password: 'short' },
    });
    expect(response.statusCode).toBe(400);
    const body = response.json();
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.details.issues.map((issue: { path: string }) => issue.path)).toEqual(
      expect.arrayContaining(['/email', '/password']),
    );
  });

  it('rejects a store id that is not a UUID with 400 (never a lookup)', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/stores/not-a-uuid',
      cookies: { [SESSION_COOKIE]: 'definitely-not-a-token' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_FAILED');
  });
});

describe('error envelope', () => {
  it('returns a standard 404 envelope with requestId for unknown routes', async () => {
    const response = await app.inject({ method: 'GET', url: '/nope?x=1' });
    expect(response.statusCode).toBe(404);
    const body = response.json();
    expect(body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route GET /nope not found',
        requestId: response.headers['x-request-id'],
      },
    });
    expect(JSON.stringify(body)).not.toMatch(/stack|at /);
  });

  it('hides the cause of an unexpected 5xx when NODE_ENV=production (no stack, no internals)', async () => {
    const SECRET_DETAIL = 'relation "payment_accounts" does not exist at /srv/app/db.js:42';
    const production = await unitServer({ NODE_ENV: 'production' }, { logLevel: 'silent' });
    production.get('/__boom', async () => {
      throw new Error(SECRET_DETAIL);
    });
    try {
      await production.ready();
      const response = await production.inject({ method: 'GET', url: '/__boom' });
      expect(response.statusCode).toBe(500);
      // Exactly the envelope and nothing else: no `details`, no `cause`, no stack.
      expect(response.json()).toEqual({
        error: {
          code: 'INTERNAL',
          message: expect.any(String),
          requestId: response.headers['x-request-id'],
        },
      });
      expect(response.body).not.toContain('payment_accounts');
      expect(response.body).not.toContain('/srv/app');
      expect(response.body).not.toMatch(/stack|\n\s+at /);
    } finally {
      await production.close();
    }
  });

  it('adds details.cause (message only) to 5xx envelopes outside production', async () => {
    const local = await unitServer({}, { logLevel: 'silent' });
    local.get('/__boom', async () => {
      throw new Error('boom cause');
    });
    try {
      await local.ready();
      const response = await local.inject({ method: 'GET', url: '/__boom' });
      expect(response.statusCode).toBe(500);
      expect(response.json().error).toMatchObject({
        code: 'INTERNAL',
        details: { cause: 'boom cause' },
      });
      expect(response.body).not.toMatch(/\n\s+at /);
    } finally {
      await local.close();
    }
  });

  it('returns a standard 404 envelope for not-yet-implemented v1 routes', async () => {
    const response = await app.inject({ method: 'POST', url: '/v1/checkout', payload: {} });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
  });

  it('maps malformed JSON to BAD_REQUEST', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{ not json',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({
      code: 'BAD_REQUEST',
      requestId: response.headers['x-request-id'],
    });
  });

  it('ignores X-Forwarded-For by default (TRUST_PROXY=false), so the limiter cannot be dodged', async () => {
    expect(app.env.TRUST_PROXY).toBe(false);
    const limited = await unitServer({}, { rateLimit: { max: 2, timeWindow: '1 minute' } });
    try {
      for (let i = 0; i < 2; i += 1) {
        const ok = await limited.inject({
          method: 'GET',
          url: '/health',
          headers: { 'x-forwarded-for': `203.0.113.${i}` },
        });
        expect(ok.statusCode).toBe(200);
      }
      // Third request rotates the header again; the key is still the socket peer -> 429.
      const blocked = await limited.inject({
        method: 'GET',
        url: '/health',
        headers: { 'x-forwarded-for': '203.0.113.99' },
      });
      expect(blocked.statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it('honours X-Forwarded-For only when TRUST_PROXY opts in', async () => {
    const trusting = await unitServer(
      { TRUST_PROXY: 'true' },
      { rateLimit: { max: 1, timeWindow: '1 minute' } },
    );
    try {
      expect(trusting.env.TRUST_PROXY).toBe(true);
      const first = await trusting.inject({
        method: 'GET',
        url: '/health',
        headers: { 'x-forwarded-for': '203.0.113.1' },
      });
      const second = await trusting.inject({
        method: 'GET',
        url: '/health',
        headers: { 'x-forwarded-for': '203.0.113.2' },
      });
      // Different forwarded clients are different rate-limit keys when the proxy is trusted.
      expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    } finally {
      await trusting.close();
    }
    const cidr = testEnv({ TRUST_PROXY: '10.0.0.0/8, 127.0.0.1' });
    expect(cidr.TRUST_PROXY).toEqual(['10.0.0.0/8', '127.0.0.1']);
  });

  it('returns a RATE_LIMITED envelope once the window is exhausted', async () => {
    const limited = await unitServer({}, { rateLimit: { max: 2, timeWindow: '1 minute' } });
    try {
      await limited.inject({ method: 'GET', url: '/health' });
      await limited.inject({ method: 'GET', url: '/health' });
      const response = await limited.inject({ method: 'GET', url: '/health' });
      expect(response.statusCode).toBe(429);
      expect(response.headers['retry-after']).toBeDefined();
      expect(response.json().error).toMatchObject({ code: 'RATE_LIMITED' });
    } finally {
      await limited.close();
    }
  });
});

describe('CORS', () => {
  it('allows only APP_BASE_URL as origin', async () => {
    const allowed = await app.inject({
      method: 'OPTIONS',
      url: '/v1/meta',
      headers: {
        origin: ORIGIN,
        'access-control-request-method': 'GET',
      },
    });
    expect(allowed.statusCode).toBe(204);
    expect(allowed.headers['access-control-allow-origin']).toBe(ORIGIN);

    // With a fixed string origin @fastify/cors always advertises APP_BASE_URL; a foreign origin is
    // never reflected, so the browser blocks the response.
    const denied = await app.inject({
      method: 'GET',
      url: '/v1/meta',
      headers: { origin: 'https://evil.example' },
    });
    expect(denied.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(denied.headers['access-control-allow-origin']).not.toBe('https://evil.example');
  });
});

describe('CSRF guard (wired into buildServer)', () => {
  const TOKEN = 'A'.repeat(43);

  it('rejects a cookie-carrying mutation from a foreign origin before any lookup', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      cookies: { [SESSION_COOKIE]: TOKEN },
      headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    });
    // Stub db: had the session hook run first, the response would be a 500.
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      error: {
        code: 'FORBIDDEN',
        message: 'Cross-site request refused',
        details: { reason: 'csrf' },
        requestId: response.headers['x-request-id'],
      },
    });
  });

  it('rejects a cookie-carrying mutation with no Origin/Referer/Sec-Fetch-Site at all', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/stores',
      cookies: { [SESSION_COOKIE]: TOKEN },
      payload: { name: 'x', slug: 'valid-slug' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.details).toEqual({ reason: 'csrf' });
  });

  it('refuses a cross-site register/login post (login CSRF) before validation, lets header-less clients through, ignores GET', async () => {
    for (const url of ['/v1/auth/login', '/v1/auth/register']) {
      const crossSite = await app.inject({
        method: 'POST',
        url,
        headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
        payload: { email: 'nope' },
      });
      expect(crossSite.statusCode, url).toBe(403);
      expect(crossSite.json().error.details).toEqual({ reason: 'csrf' });
      expect(crossSite.headers['set-cookie']).toBeUndefined();
    }
    const headerless = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'nope' },
    });
    expect(headerless.statusCode).toBe(400); // validation, not csrf: no browser header at all
    const read = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      cookies: { [SESSION_COOKIE]: 'garbage' },
      headers: { origin: 'https://evil.example' },
    });
    expect(read.statusCode).toBe(401);
  });
});
