/**
 * Integration tests for the M1 contract (design §4.3) against a real PostgreSQL.
 *
 * A throw-away database is created on the local Docker Postgres (DATABASE_URL from the shell, then
 * the repo-root `.env`, then the `.env.example` default; never a Neon URL), migrated from scratch
 * with `runMigrations`, and dropped afterwards. The server under test is a real `buildServer()`
 * sharing that handle, so sessions, RLS scopes, the SECURITY DEFINER lookups and the error envelope
 * are all exercised end to end through `inject()`.
 *
 * Skips loudly when Postgres is unreachable on a developer machine; FAILS when CI is truthy (CI
 * provides the service, so a skip there would hide a broken tenant boundary).
 */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

import {
  createDb,
  type DbHandle,
  memberships,
  runMigrations,
  UNRESTRICTED_LOGIN_MESSAGE,
  withUserScope,
} from '@veilcommerce/db';
import { NON_DURABLE_STORAGE_LABEL } from '@veilcommerce/storage';
import { config as loadDotenv } from 'dotenv';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { INVALID_CREDENTIALS_MESSAGE } from './routes/v1/auth.js';
import { SESSION_COOKIE } from './plugins/session.js';
import { type ApiServer, buildServer } from './server.js';
import { testEnv } from './test-env.js';

loadDotenv({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

/** Mirrors `.env.example` and `infra/docker-compose.yml` (dev-only credentials). */
const DEFAULT_LOCAL_DATABASE_URL =
  'postgres://veilcommerce:veilcommerce@localhost:5432/veilcommerce';

const adminUrl =
  process.env.DATABASE_URL && process.env.DATABASE_URL.length > 0
    ? process.env.DATABASE_URL
    : DEFAULT_LOCAL_DATABASE_URL;

// Safety net: these tests CREATE/DROP databases. Only ever against the local compose service.
if (/neon\.tech|vercel|supabase\.co/i.test(adminUrl)) {
  throw new Error(
    '[apps/api v1.integration.test] DATABASE_URL points at a hosted Postgres; the API integration tests only run against the local Docker service.',
  );
}

const required =
  process.env.CI !== undefined && !['', '0', 'false'].includes(process.env.CI.toLowerCase());

async function probe(url: string): Promise<boolean> {
  const client = postgres(url, { max: 1, connect_timeout: 3, onnotice: () => {} });
  try {
    await Promise.race([
      client`select 1`,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
    ]);
    return true;
  } catch (error) {
    console.warn(
      '\n' +
        '================================================================================\n' +
        ' @veilcommerce/api v1 integration tests SKIPPED: Postgres is not reachable.\n' +
        ` DATABASE_URL (password redacted): ${url.replace(/:\/\/([^:]+):[^@]+@/, '://$1:***@')}\n` +
        ' Start it with: docker compose -f infra/docker-compose.yml up -d postgres\n' +
        ` Reason: ${error instanceof Error ? error.message : String(error)}\n` +
        '================================================================================\n',
    );
    return false;
  } finally {
    await client.end({ timeout: 1 });
  }
}

const available = await probe(adminUrl);
if (!available && required) {
  throw new Error(
    '[apps/api v1.integration.test] CI is set but Postgres is not reachable; the M1 tenancy suite must run in CI.',
  );
}

const ORIGIN = 'http://localhost:3000';
const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_api_test_${suffix}`;
const PASSWORD = 'correct horse battery staple';

interface Actor {
  email: string;
  userId: string;
  orgId: string;
  /** Raw cookie token from registration. */
  token: string;
}

interface CallOptions {
  token?: string | undefined;
  payload?: unknown;
  headers?: Record<string, string> | undefined;
  remoteAddress?: string | undefined;
  /** Set false to omit the `Origin` header that satisfies the CSRF guard. */
  withOrigin?: boolean;
}

function sessionCookieOf(response: LightMyRequestResponse) {
  return response.cookies.find((cookie) => cookie.name === SESSION_COOKIE);
}

/** Error body without the per-request id, for "identical body" comparisons. */
function errorWithoutRequestId(response: LightMyRequestResponse) {
  const body = response.json() as { error: Record<string, unknown> };
  const { requestId: _requestId, ...rest } = body.error;
  return rest;
}

describe.skipIf(!available)('M1 API against real Postgres (two-tenant adversarial flow)', () => {
  let admin: ReturnType<typeof postgres>;
  let handle: DbHandle;
  let testDbUrl: string;
  let app: ApiServer;

  async function call(
    method: InjectOptions['method'],
    url: string,
    options: CallOptions = {},
  ): Promise<LightMyRequestResponse> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.withOrigin !== false) headers.origin = ORIGIN;
    return app.inject({
      method,
      url,
      headers,
      ...(options.token !== undefined ? { cookies: { [SESSION_COOKIE]: options.token } } : {}),
      ...(options.payload !== undefined ? { payload: options.payload as string } : {}),
      ...(options.remoteAddress !== undefined ? { remoteAddress: options.remoteAddress } : {}),
    });
  }

  async function register(label: string, remoteAddress: string): Promise<Actor> {
    const email = `${label}-${suffix}@example.com`;
    const response = await call('POST', '/v1/auth/register', {
      payload: { email, password: PASSWORD, orgName: `${label.toUpperCase()} Org` },
      remoteAddress,
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json() as { user: { id: string; email: string }; org: { id: string } };
    const cookie = sessionCookieOf(response);
    expect(cookie).toBeDefined();
    return { email, userId: body.user.id, orgId: body.org.id, token: cookie?.value ?? '' };
  }

  let A: Actor;
  let B: Actor;
  let M: Actor; // becomes a plain `member` of A's organisation
  let alphaId: string; // A's draft store
  let betaId: string; // A's store that gets published

  beforeAll(async () => {
    admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`CREATE DATABASE "${testDbName}"`);
    const url = new URL(adminUrl);
    url.pathname = `/${testDbName}`;
    testDbUrl = url.toString();
    handle = createDb(testDbUrl, { max: 3 });
    await runMigrations(handle);

    app = await buildServer({
      env: testEnv({ DATABASE_URL: testDbUrl, APP_BASE_URL: ORIGIN, REDIS_URL: '' }),
      db: handle,
      // The global limiter is not under test here; the per-route auth limit is (it is fixed).
      rateLimit: { max: 10_000, timeWindow: '1 minute' },
    });
    await app.ready();

    A = await register('alice', '203.0.113.1');
    B = await register('bob', '203.0.113.2');
    M = await register('mallory', '203.0.113.3');
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
    if (admin) {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
      await admin.end({ timeout: 2 });
    }
  }, 60_000);

  // -------------------------------------------------------------------------
  // Accounts and sessions
  // -------------------------------------------------------------------------

  it('register answers 201 with the DTO and a vc_session cookie with the design 4.1 attributes', async () => {
    const response = await call('POST', '/v1/auth/register', {
      payload: { email: `carol-${suffix}@example.com`, password: PASSWORD },
      remoteAddress: '203.0.113.4',
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      user: { id: expect.stringMatching(/^[0-9a-f-]{36}$/), email: `carol-${suffix}@example.com` },
      // orgName omitted -> the e-mail local part.
      org: { id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: `carol-${suffix}` },
    });
    const cookie = sessionCookieOf(response);
    expect(cookie).toMatchObject({
      name: SESSION_COOKIE,
      value: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      maxAge: 720 * 3600,
    });
    // http APP_BASE_URL + APP_ENV=local -> not Secure (every other combination is).
    expect(cookie?.secure).toBeFalsy();
    expect(response.body).not.toContain(cookie?.value ?? 'never');
  });

  it('register refuses a duplicate e-mail (case-insensitively) with 409 CONFLICT field email', async () => {
    const response = await call('POST', '/v1/auth/register', {
      payload: { email: A.email.toUpperCase(), password: PASSWORD },
      remoteAddress: '203.0.113.5',
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({
      code: 'CONFLICT',
      details: { field: 'email' },
      requestId: response.headers['x-request-id'],
    });
    expect(sessionCookieOf(response)).toBeUndefined();
  });

  it('GET /v1/auth/me returns the user and their organisations with roles', async () => {
    const response = await call('GET', '/v1/auth/me', { token: A.token });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      user: { id: A.userId, email: A.email, createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) },
      orgs: [{ id: A.orgId, name: 'ALICE Org', role: 'owner' }],
    });
  });

  it('login refuses a wrong password and an unknown e-mail with the identical 401 body', async () => {
    const wrongPassword = await call('POST', '/v1/auth/login', {
      payload: { email: A.email, password: 'definitely not it' },
    });
    const unknownEmail = await call('POST', '/v1/auth/login', {
      payload: { email: `nobody-${suffix}@example.com`, password: PASSWORD },
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(errorWithoutRequestId(wrongPassword)).toEqual({
      code: 'UNAUTHENTICATED',
      message: INVALID_CREDENTIALS_MESSAGE,
    });
    expect(errorWithoutRequestId(unknownEmail)).toEqual(errorWithoutRequestId(wrongPassword));
    expect(sessionCookieOf(wrongPassword)).toBeUndefined();
  });

  it('login issues a second, independent session; logout revokes exactly that one', async () => {
    const login = await call('POST', '/v1/auth/login', {
      payload: { email: A.email.toUpperCase(), password: PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toEqual({ user: { id: A.userId, email: A.email } });
    const second = sessionCookieOf(login)?.value;
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).not.toBe(A.token);

    const me = await call('GET', '/v1/auth/me', { token: second });
    expect(me.statusCode).toBe(200);

    const logout = await call('POST', '/v1/auth/logout', { token: second });
    expect(logout.statusCode).toBe(204);
    expect(logout.body).toBe('');
    const cleared = sessionCookieOf(logout);
    expect(cleared).toMatchObject({ name: SESSION_COOKIE, value: '', maxAge: 0, path: '/' });

    // The revoked token is dead server-side even if a client keeps sending it...
    const replay = await call('GET', '/v1/auth/me', { token: second });
    expect(replay.statusCode).toBe(401);
    // ...while the registration session is untouched.
    const still = await call('GET', '/v1/auth/me', { token: A.token });
    expect(still.statusCode).toBe(200);
  });

  it('login is limited to 10 attempts per minute per IP (11th -> 429 RATE_LIMITED)', async () => {
    const attacker = '198.51.100.7';
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const response = await call('POST', '/v1/auth/login', {
        payload: { email: A.email, password: `guess-${attempt}` },
        remoteAddress: attacker,
      });
      expect(response.statusCode, `attempt ${attempt}`).toBe(401);
      expect(response.headers['x-ratelimit-limit']).toBe('10');
    }
    const eleventh = await call('POST', '/v1/auth/login', {
      payload: { email: A.email, password: PASSWORD },
      remoteAddress: attacker,
    });
    expect(eleventh.statusCode).toBe(429);
    expect(eleventh.json().error.code).toBe('RATE_LIMITED');
    expect(eleventh.headers['retry-after']).toBeDefined();
    expect(sessionCookieOf(eleventh)).toBeUndefined();

    // Another client is unaffected by the attacker's counter.
    const other = await call('POST', '/v1/auth/login', {
      payload: { email: A.email, password: PASSWORD },
      remoteAddress: '198.51.100.8',
    });
    expect(other.statusCode).toBe(200);
  });

  it('a cookie-carrying mutation without Origin / Sec-Fetch-Site is refused by the CSRF guard', async () => {
    const bare = await call('POST', '/v1/stores', {
      token: A.token,
      payload: { name: 'x', slug: `csrf-${suffix}` },
      withOrigin: false,
    });
    expect(bare.statusCode).toBe(403);
    expect(bare.json().error).toMatchObject({ code: 'FORBIDDEN', details: { reason: 'csrf' } });

    const foreign = await call('POST', '/v1/stores', {
      token: A.token,
      payload: { name: 'x', slug: `csrf-${suffix}` },
      withOrigin: false,
      headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    });
    expect(foreign.statusCode).toBe(403);

    const browser = await call('GET', '/v1/stores', {
      token: A.token,
      withOrigin: false,
      headers: { 'sec-fetch-site': 'same-origin' },
    });
    expect(browser.statusCode).toBe(200);
  });

  it('login CSRF: a cross-site register/login post is refused and installs no cookie; a header-less client may log in', async () => {
    const ip = '198.51.100.21';
    const crossSite = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' };

    const registerAttack = await call('POST', '/v1/auth/register', {
      payload: { email: `evil-${suffix}@example.com`, password: PASSWORD },
      withOrigin: false,
      headers: crossSite,
      remoteAddress: ip,
    });
    expect(registerAttack.statusCode).toBe(403);
    expect(registerAttack.json().error).toMatchObject({
      code: 'FORBIDDEN',
      details: { reason: 'csrf' },
    });
    expect(sessionCookieOf(registerAttack)).toBeUndefined();

    const loginAttack = await call('POST', '/v1/auth/login', {
      payload: { email: A.email, password: PASSWORD },
      withOrigin: false,
      headers: crossSite,
      remoteAddress: ip,
    });
    expect(loginAttack.statusCode).toBe(403);
    expect(sessionCookieOf(loginAttack)).toBeUndefined();

    // A foreign Origin alone (older browser without Sec-Fetch-Site) is enough to refuse.
    const originOnly = await call('POST', '/v1/auth/login', {
      payload: { email: A.email, password: PASSWORD },
      withOrigin: false,
      headers: { origin: 'https://evil.example' },
      remoteAddress: ip,
    });
    expect(originOnly.statusCode).toBe(403);

    // Neither header: a non-browser client, allowed (rate limited like any login).
    const headerless = await call('POST', '/v1/auth/login', {
      payload: { email: A.email, password: PASSWORD },
      withOrigin: false,
      remoteAddress: ip,
    });
    expect(headerless.statusCode, headerless.body).toBe(200);
    expect(sessionCookieOf(headerless)).toBeDefined();
  });

  // -------------------------------------------------------------------------
  // Stores: A creates `alpha` (draft) and `beta` (published)
  // -------------------------------------------------------------------------

  it('A creates alpha (draft, default org, default currency) and gets a StoreDto with role owner', async () => {
    const response = await call('POST', '/v1/stores', {
      token: A.token,
      payload: { name: 'Alpha Store', slug: `alpha-${suffix}` },
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json();
    expect(body).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      orgId: A.orgId,
      slug: `alpha-${suffix}`,
      name: 'Alpha Store',
      status: 'draft',
      currency: 'USD',
      description: null,
      supportEmail: null,
      themeJson: {},
      publishedAt: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
      role: 'owner',
    });
    alphaId = body.id;
  });

  it('A creates beta with an explicit orgId and currency, then publishes it (publishedAt set once)', async () => {
    const created = await call('POST', '/v1/stores', {
      token: A.token,
      payload: { name: 'Beta', slug: `beta-${suffix}`, currency: 'eur', orgId: A.orgId },
    });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json()).toMatchObject({ currency: 'EUR', status: 'draft', publishedAt: null });
    betaId = created.json().id;

    const published = await call('PATCH', `/v1/stores/${betaId}`, {
      token: A.token,
      payload: { status: 'published', description: '  Hand-made things  ' },
    });
    expect(published.statusCode, published.body).toBe(200);
    expect(published.json()).toMatchObject({
      status: 'published',
      publishedAt: expect.stringMatching(/^\d{4}-/),
      description: 'Hand-made things',
    });
    const firstPublishedAt = published.json().publishedAt;

    // Unpublish and re-publish: published_at keeps the first value.
    await call('PATCH', `/v1/stores/${betaId}`, { token: A.token, payload: { status: 'draft' } });
    const again = await call('PATCH', `/v1/stores/${betaId}`, {
      token: A.token,
      payload: { status: 'published' },
    });
    expect(again.json().publishedAt).toBe(firstPublishedAt);
  });

  it('GET /v1/stores lists both of A stores with roles; GET /v1/stores/:id returns one', async () => {
    const list = await call('GET', '/v1/stores', { token: A.token });
    expect(list.statusCode).toBe(200);
    const items = list.json().items as { id: string; role: string }[];
    expect(items.map((item) => item.id)).toEqual([alphaId, betaId]);
    expect(items.every((item) => item.role === 'owner')).toBe(true);

    const one = await call('GET', `/v1/stores/${alphaId}`, { token: A.token });
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ id: alphaId, slug: `alpha-${suffix}`, role: 'owner' });
  });

  it('slug collision -> 409 CONFLICT field slug; reserved slug -> 400 VALIDATION_FAILED', async () => {
    const taken = await call('POST', '/v1/stores', {
      token: B.token,
      payload: { name: 'Mine too', slug: `alpha-${suffix}` },
    });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toMatchObject({ code: 'CONFLICT', details: { field: 'slug' } });

    const reserved = await call('POST', '/v1/stores', {
      token: B.token,
      payload: { name: 'Nope', slug: 'admin' },
    });
    expect(reserved.statusCode).toBe(400);
    const issues = reserved.json().error.details.issues as { path: string; message: string }[];
    expect(issues).toEqual([{ path: '/slug', message: 'slug is reserved' }]);
  });

  it('PATCH validates the body: empty patch, bad theme token, bad e-mail -> 400', async () => {
    const empty = await call('PATCH', `/v1/stores/${alphaId}`, { token: A.token, payload: {} });
    expect(empty.statusCode).toBe(400);
    const theme = await call('PATCH', `/v1/stores/${alphaId}`, {
      token: A.token,
      payload: { themeJson: { accentColor: '#abc', js: 'alert(1)' } },
    });
    expect(theme.statusCode).toBe(400);
    const email = await call('PATCH', `/v1/stores/${alphaId}`, {
      token: A.token,
      payload: { supportEmail: 'not-an-email' },
    });
    expect(email.statusCode).toBe(400);
  });

  it('PATCH updates copy, support e-mail and theme; slug may change only until the first publish', async () => {
    const updated = await call('PATCH', `/v1/stores/${alphaId}`, {
      token: A.token,
      payload: {
        name: 'Alpha Renamed',
        supportEmail: 'Help@Example.com',
        themeJson: { accentColor: '#A1B2C3' },
        slug: `alpha2-${suffix}`,
      },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json()).toMatchObject({
      name: 'Alpha Renamed',
      supportEmail: 'help@example.com',
      themeJson: { accentColor: '#a1b2c3' },
      slug: `alpha2-${suffix}`,
      status: 'draft',
    });

    const frozen = await call('PATCH', `/v1/stores/${betaId}`, {
      token: A.token,
      payload: { slug: `beta2-${suffix}` },
    });
    expect(frozen.statusCode).toBe(409);
    expect(frozen.json().error).toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
      details: { field: 'slug', reason: 'published_before', status: 'published' },
    });

    // Publish -> unpublish -> rename must not free a slug that has been public: still 409, and the
    // old slug stays taken for other tenants.
    const unpublish = await call('PATCH', `/v1/stores/${betaId}`, {
      token: A.token,
      payload: { status: 'draft' },
    });
    expect(unpublish.statusCode).toBe(200);
    const stillFrozen = await call('PATCH', `/v1/stores/${betaId}`, {
      token: A.token,
      payload: { slug: `beta2-${suffix}` },
    });
    expect(stillFrozen.statusCode).toBe(409);
    expect(stillFrozen.json().error.details).toEqual({
      field: 'slug',
      reason: 'published_before',
      status: 'draft',
    });
    const squat = await call('POST', '/v1/stores', {
      token: B.token,
      payload: { name: 'Squat beta', slug: `beta-${suffix}` },
    });
    expect(squat.statusCode).toBe(409);
    expect(squat.json().error.details).toEqual({ field: 'slug' });
    const republish = await call('PATCH', `/v1/stores/${betaId}`, {
      token: A.token,
      payload: { status: 'published' },
    });
    expect(republish.statusCode).toBe(200);
    expect(republish.json()).toMatchObject({ status: 'published', slug: `beta-${suffix}` });

    // Clearing with null works for nullable copy fields.
    const cleared = await call('PATCH', `/v1/stores/${alphaId}`, {
      token: A.token,
      payload: { supportEmail: null },
    });
    expect(cleared.json().supportEmail).toBeNull();
  });

  // -------------------------------------------------------------------------
  // Tenant boundary: B must not see or touch A's stores
  // -------------------------------------------------------------------------

  it('B sees no stores and gets 404 (not 403) on GET/PATCH of alpha and beta by id', async () => {
    const list = await call('GET', '/v1/stores', { token: B.token });
    expect(list.json()).toEqual({ items: [] });

    for (const id of [alphaId, betaId]) {
      const read = await call('GET', `/v1/stores/${id}`, { token: B.token });
      expect(read.statusCode).toBe(404);
      expect(read.json().error).toMatchObject({ code: 'NOT_FOUND', message: 'store not found' });

      const write = await call('PATCH', `/v1/stores/${id}`, {
        token: B.token,
        payload: { name: 'pwned', status: 'archived' },
      });
      expect(write.statusCode).toBe(404);
      expect(write.json().error.message).toBe('store not found');
    }

    // Nothing changed for A.
    const beta = await call('GET', `/v1/stores/${betaId}`, { token: A.token });
    expect(beta.json()).toMatchObject({ name: 'Beta', status: 'published' });
  });

  it('B cannot create a store in A organisation: 404 because the org is not visible', async () => {
    const response = await call('POST', '/v1/stores', {
      token: B.token,
      payload: { name: 'Squatter', slug: `squat-${suffix}`, orgId: A.orgId },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toMatchObject({ code: 'NOT_FOUND' });
    const list = await call('GET', '/v1/stores', { token: A.token });
    expect((list.json().items as unknown[]).length).toBe(2);
  });

  it('a member of A organisation can read its stores but gets 403 on PATCH and on create', async () => {
    // Seed the roster row under A's own scope (memberships_owner_write policy).
    await withUserScope(handle, A.userId, async ({ tx }) => {
      await tx.insert(memberships).values({ orgId: A.orgId, userId: M.userId, role: 'member' });
    });

    const me = await call('GET', '/v1/auth/me', { token: M.token });
    expect(me.json().orgs).toEqual(
      expect.arrayContaining([{ id: A.orgId, name: 'ALICE Org', role: 'member' }]),
    );

    const read = await call('GET', `/v1/stores/${alphaId}`, { token: M.token });
    expect(read.statusCode).toBe(200);
    expect(read.json().role).toBe('member');

    const write = await call('PATCH', `/v1/stores/${alphaId}`, {
      token: M.token,
      payload: { name: 'member edit' },
    });
    expect(write.statusCode).toBe(403);
    expect(write.json().error).toMatchObject({
      code: 'FORBIDDEN',
      details: { reason: 'manager_role_required', role: 'member' },
    });

    const create = await call('POST', '/v1/stores', {
      token: M.token,
      payload: { name: 'Member store', slug: `member-${suffix}`, orgId: A.orgId },
    });
    expect(create.statusCode).toBe(403);
    expect(create.json().error.details).toEqual({
      reason: 'manager_role_required',
      role: 'member',
    });

    // Without orgId, the member's OWN org (they registered one) is the default and works.
    const own = await call('POST', '/v1/stores', {
      token: M.token,
      payload: { name: 'Mallory own', slug: `mallory-${suffix}` },
    });
    expect(own.statusCode).toBe(201);
    expect(own.json()).toMatchObject({ orgId: M.orgId, role: 'owner' });
  });

  // -------------------------------------------------------------------------
  // Public storefront lookup
  // -------------------------------------------------------------------------

  it('GET /v1/public/stores/:slug: 404 while draft, 200 without ids once published, 404 when archived', async () => {
    const draft = await call('GET', `/v1/public/stores/alpha2-${suffix}`);
    expect(draft.statusCode).toBe(404);

    const published = await call('GET', `/v1/public/stores/beta-${suffix}`);
    expect(published.statusCode).toBe(200);
    // `toEqual`, not `toMatchObject`: the key set IS the contract, so a field added to
    // `publicStoreDtoSchema` has to be declared here before it can reach a buyer. M2 extended the
    // route with the first page of published products (design §7.2); this store has none, so the
    // page is the empty `{ items, nextCursor }` body rather than an absent field.
    expect(published.json()).toEqual({
      slug: `beta-${suffix}`,
      name: 'Beta',
      description: 'Hand-made things',
      currency: 'EUR',
      themeJson: {},
      supportEmail: null,
      products: { items: [], nextCursor: null },
    });
    // The store id is the server-side bridge to the public catalogue scope the embedded page is
    // read under; it must still not appear anywhere in the body.
    expect(published.body).not.toContain(betaId);
    expect(published.body).not.toContain(A.orgId);

    const archive = await call('PATCH', `/v1/stores/${betaId}`, {
      token: A.token,
      payload: { status: 'archived' },
    });
    expect(archive.statusCode).toBe(200);
    const archived = await call('GET', `/v1/public/stores/beta-${suffix}`);
    expect(archived.statusCode).toBe(404);

    const missing = await call('GET', `/v1/public/stores/never-${suffix}`);
    expect(missing.statusCode).toBe(404);
    // Missing, draft and archived are indistinguishable.
    expect(errorWithoutRequestId(archived)).toEqual(errorWithoutRequestId(missing));
    expect(errorWithoutRequestId(draft)).toEqual(errorWithoutRequestId(missing));
  });

  it('PATCH status follows the transition map: archived restores to draft only; same status is a no-op', async () => {
    const setStatus = (id: string, status: string) =>
      call('PATCH', `/v1/stores/${id}`, { token: A.token, payload: { status } });

    // beta is archived (previous test): archived -> published is refused, archived -> archived no-op.
    const direct = await setStatus(betaId, 'published');
    expect(direct.statusCode).toBe(409);
    expect(direct.json().error).toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
      details: { field: 'status', from: 'archived', to: 'published' },
    });
    const noop = await setStatus(betaId, 'archived');
    expect(noop.statusCode).toBe(200);
    expect(noop.json().status).toBe('archived');
    // archived -> draft -> published (the restore path) keeps the original publishedAt.
    const restored = await setStatus(betaId, 'draft');
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ status: 'draft' });
    const republished = await setStatus(betaId, 'published');
    expect(republished.statusCode).toBe(200);
    expect(republished.json().publishedAt).toBe(restored.json().publishedAt);

    // alpha is a never-published draft: draft -> archived -> draft are the remaining arcs.
    expect((await setStatus(alphaId, 'archived')).json().status).toBe('archived');
    expect((await setStatus(alphaId, 'draft')).json()).toMatchObject({
      status: 'draft',
      publishedAt: null,
    });
    // The zod schema still refuses anything outside the vocabulary before the repository runs.
    const bogus = await setStatus(alphaId, 'live');
    expect(bogus.statusCode).toBe(400);
    expect(bogus.json().error.code).toBe('VALIDATION_FAILED');
  });

  // -------------------------------------------------------------------------
  // Infrastructure through the shared handle
  // -------------------------------------------------------------------------

  it('GET /ready probes Postgres through app.db and reports redis not-configured and the storage port', async () => {
    const response = await call('GET', '/ready');
    expect(response.statusCode).toBe(200);
    // `toEqual` over the whole body: `readinessResponseSchema` is the serializer, so this is the
    // only place that proves a computed check actually REACHES a client. `checks.storage` was
    // absent here until the schema declared it, even though `runReadiness` had always built it.
    expect(response.json()).toEqual({
      status: 'ok',
      checks: {
        db: { status: 'ok', latencyMs: expect.any(Number) },
        redis: 'not-configured',
        // `.env.example` ships `STORAGE_DRIVER=fs`, the documented local/CI default (ADR-0012).
        storage: {
          driver: 'fs',
          durable: false,
          label: NON_DURABLE_STORAGE_LABEL,
        },
        process: { status: 'ok', underPressure: false },
      },
    });
    // Reported, never scored: a non-durable driver leaves readiness `ok`. And nothing addressable
    // rides along - no bucket, endpoint, key, sink secret or object key.
    expect(response.json().status).toBe('ok');
    for (const forbidden of ['R2_', 'bucket', 'endpoint', 'secret', 'stores/', '.veilcommerce']) {
      expect(response.body.toLowerCase(), forbidden).not.toContain(forbidden.toLowerCase());
    }
  });

  it('buildServer refuses the dev superuser login outside APP_ENV=local (assertRestrictedLogin)', async () => {
    await expect(
      buildServer({
        env: testEnv({
          DATABASE_URL: testDbUrl,
          APP_BASE_URL: ORIGIN,
          APP_ENV: 'sandbox',
          REDIS_URL: '',
        }),
      }),
    ).rejects.toThrow(UNRESTRICTED_LOGIN_MESSAGE);

    // The same login is tolerated (with a warning) under APP_ENV=local, and the owned pool closes.
    const local = await buildServer({
      env: testEnv({ DATABASE_URL: testDbUrl, APP_BASE_URL: ORIGIN, REDIS_URL: '' }),
    });
    try {
      const health = await local.inject({ method: 'GET', url: '/health' });
      expect(health.statusCode).toBe(200);
    } finally {
      await local.close();
    }
  });
});
