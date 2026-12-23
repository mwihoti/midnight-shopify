/**
 * Integration tests for the M2 merchant catalogue routes (design §7.1) against a real PostgreSQL.
 *
 * Same harness as `v1.integration.test.ts` - a throw-away database created on the local Docker
 * Postgres, migrated from scratch, a real `buildServer()` sharing the handle, and every request
 * through `call()` so the global CSRF guard is satisfied rather than bypassed. Skips loudly when
 * Postgres is unreachable on a developer machine; FAILS when `CI` is truthy.
 *
 * What is proved here, beyond the happy path: a second merchant gets `404` and never `403` on the
 * first's product; a member of the organisation gets `403` with `manager_role_required`; publishing
 * without a verified asset is `422`; a slug change after publication is `409` AND rolls back the
 * field update sent in the same PATCH; and keyset pagination advances, clamps an over-large `?limit`
 * and refuses a forged `?cursor`.
 *
 * The four asset routes belong to `routes/v1/assets.ts` (another module), so the one verified asset
 * this suite needs is seeded directly through `productAssetsRepository` under the store's own scope
 * - the same "seed what the API cannot create" pattern `v1.integration.test.ts` uses for memberships.
 */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

import {
  createDb,
  type DbHandle,
  memberships,
  productAssetsRepository,
  runMigrations,
  withStoreScope,
  withUserScope,
} from '@veilcommerce/db';
import { config as loadDotenv } from 'dotenv';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
    '[apps/api products.integration.test] DATABASE_URL points at a hosted Postgres; the API integration tests only run against the local Docker service.',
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
        ' @veilcommerce/api M2 product integration tests SKIPPED: Postgres is not reachable.\n' +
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
    '[apps/api products.integration.test] CI is set but Postgres is not reachable; the M2 catalogue suite must run in CI.',
  );
}

const ORIGIN = 'http://localhost:3000';
const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_api_products_test_${suffix}`;
const PASSWORD = 'correct horse battery staple';

interface Actor {
  email: string;
  userId: string;
  orgId: string;
  /** Raw cookie token from registration. */
  token: string;
  /** Own remote address, so per-route rate limits never couple two actors. */
  ip: string;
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

describe.skipIf(!available)('M2 merchant catalogue against real Postgres', () => {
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

  /** `call` options for one actor: their session cookie and their own IP. */
  function as(actor: Actor, options: CallOptions = {}): CallOptions {
    return { token: actor.token, remoteAddress: actor.ip, ...options };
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
    return {
      email,
      userId: body.user.id,
      orgId: body.org.id,
      token: cookie?.value ?? '',
      ip: remoteAddress,
    };
  }

  /**
   * Seed one `verified` asset for a product, the way `complete` eventually will. Mirrors the key
   * layout of M2 design §3.1 without going near storage: this suite does not test uploads.
   */
  async function seedVerifiedAsset(storeId: string, productId: string, fileName: string) {
    return withStoreScope(handle, storeId, async (scope) => {
      const version = await productAssetsRepository.nextVersion(scope, productId);
      expect(version).not.toBeNull();
      const pending = await productAssetsRepository.createPending(scope, {
        productId,
        objectKey: `stores/${storeId}/products/${productId}/assets/${randomBytes(8).toString('hex')}/v${version ?? 1}/${fileName}`,
        version: version ?? 1,
        fileName,
        contentType: 'application/pdf',
        intentExpiresAt: new Date(Date.now() + 600_000),
      });
      expect(pending).not.toBeNull();
      return productAssetsRepository.markVerified(scope, pending?.id ?? '', {
        contentHash: 'a'.repeat(64),
        sizeBytes: 2048n,
      });
    });
  }

  let A: Actor;
  let B: Actor;
  let M: Actor; // a plain `member` of A's organisation
  let storeId: string; // A's store
  let bobStoreId: string; // B's own store
  let productId: string; // A's first product

  beforeAll(async () => {
    admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`CREATE DATABASE "${testDbName}"`);
    const url = new URL(adminUrl);
    url.pathname = `/${testDbName}`;
    testDbUrl = url.toString();
    handle = createDb(testDbUrl, { max: 3 });
    // `runMigrations` retries the cross-database catalogue race itself (see `packages/db/src/
    // migrator.ts`): four suites in this package each create and migrate their own database while
    // vitest runs test FILES in parallel, and migration 0001's cluster-wide
    // `ALTER ROLE veilcommerce_service BYPASSRLS` makes two simultaneous runs collide on the shared
    // `pg_authid` tuple with XX000 "tuple concurrently updated".
    await runMigrations(handle);

    app = await buildServer({
      env: testEnv({ DATABASE_URL: testDbUrl, APP_BASE_URL: ORIGIN, REDIS_URL: '' }),
      db: handle,
      // The global limiter is not under test; the per-route write limit is (it is fixed).
      rateLimit: { max: 10_000, timeWindow: '1 minute' },
    });
    await app.ready();

    A = await register('alice', '203.0.113.11');
    B = await register('bob', '203.0.113.12');
    M = await register('mallory', '203.0.113.13');

    const store = await call('POST', '/v1/stores', {
      ...as(A),
      payload: { name: 'Alpha', slug: `alpha-${suffix}`, currency: 'EUR' },
    });
    expect(store.statusCode, store.body).toBe(201);
    storeId = store.json().id as string;

    const bobStore = await call('POST', '/v1/stores', {
      ...as(B),
      payload: { name: 'Bobs', slug: `bobs-${suffix}` },
    });
    expect(bobStore.statusCode, bobStore.body).toBe(201);
    bobStoreId = bobStore.json().id as string;

    // The roster row the API cannot create, under A's own scope (memberships_owner_write).
    await withUserScope(handle, A.userId, async ({ tx }) => {
      await tx.insert(memberships).values({ orgId: A.orgId, userId: M.userId, role: 'member' });
    });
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
  // Lifecycle
  // -------------------------------------------------------------------------

  it('POST creates a draft product with the STORE currency and a string priceMinor', async () => {
    const response = await call('POST', `/v1/stores/${storeId}/products`, {
      ...as(A),
      // `currency` is not in the schema; a caller cannot pick one even by sending it.
      payload: {
        slug: `guide-${suffix}`,
        title: 'The Guide',
        description: 'A plain-text description',
        priceMinor: '2500',
        currency: 'JPY',
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json();
    expect(body).toMatchObject({
      storeId,
      slug: `guide-${suffix}`,
      title: 'The Guide',
      description: 'A plain-text description',
      priceMinor: '2500',
      currency: 'EUR',
      status: 'draft',
      publishedAt: null,
    });
    // bigint crossed the wire as a string, not a number and not an opaque 500.
    expect(typeof body.priceMinor).toBe('string');
    expect(body).not.toHaveProperty('objectKey');
    productId = body.id as string;
  });

  it('GET lists and reads the product back under the store scope', async () => {
    const list = await call('GET', `/v1/stores/${storeId}/products`, as(A));
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toMatchObject({ nextCursor: null });
    expect((list.json().items as { id: string }[]).map((item) => item.id)).toEqual([productId]);

    const read = await call('GET', `/v1/stores/${storeId}/products/${productId}`, as(A));
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ id: productId, status: 'draft' });

    const filtered = await call('GET', `/v1/stores/${storeId}/products?status=published`, as(A));
    expect(filtered.json()).toEqual({ items: [], nextCursor: null });
  });

  it('PATCH updates fields; priceMinor stays exact and currency cannot be changed', async () => {
    const response = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { title: 'The Guide, 2nd edition', priceMinor: '3999', currency: 'USD' },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      title: 'The Guide, 2nd edition',
      priceMinor: '3999',
      currency: 'EUR',
    });
  });

  it('publishing without a verified asset is 422 UNPROCESSABLE, not 409', async () => {
    const response = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { status: 'published' },
    });
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json().error).toMatchObject({
      code: 'UNPROCESSABLE',
      details: { field: 'status', reason: 'verified_asset_required', verifiedAssets: 0 },
    });

    const unchanged = await call('GET', `/v1/stores/${storeId}/products/${productId}`, as(A));
    expect(unchanged.json()).toMatchObject({ status: 'draft', publishedAt: null });
  });

  it('a pending asset does not count; a verified one lets the product publish', async () => {
    await withStoreScope(handle, storeId, async (scope) => {
      const version = await productAssetsRepository.nextVersion(scope, productId);
      await productAssetsRepository.createPending(scope, {
        productId,
        objectKey: `stores/${storeId}/products/${productId}/assets/pending/v${version ?? 1}/draft.pdf`,
        version: version ?? 1,
        fileName: 'draft.pdf',
        contentType: 'application/pdf',
        intentExpiresAt: new Date(Date.now() + 600_000),
      });
    });
    const stillRefused = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { status: 'published' },
    });
    expect(stillRefused.statusCode, stillRefused.body).toBe(422);

    await seedVerifiedAsset(storeId, productId, 'guide.pdf');

    const published = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { status: 'published' },
    });
    expect(published.statusCode, published.body).toBe(200);
    expect(published.json().status).toBe('published');
    expect(published.json().publishedAt).not.toBeNull();
  });

  it('a slug change after publication is 409 and rolls the field update in the same PATCH back', async () => {
    const before = await call('GET', `/v1/stores/${storeId}/products/${productId}`, as(A));
    const titleBefore = before.json().title as string;

    const response = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { title: 'renamed in the same request', slug: `renamed-${suffix}` },
    });
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error).toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
      details: { field: 'slug', reason: 'published_before' },
    });

    const after = await call('GET', `/v1/stores/${storeId}/products/${productId}`, as(A));
    expect(after.json()).toMatchObject({ title: titleBefore, slug: `guide-${suffix}` });
  });

  it('a refused transition rolls back the fields patched in the same request', async () => {
    // published -> archived -> published is refused by the transition map, and the title sent with
    // it must not survive: both steps run inside one `withStoreScope` transaction.
    const archived = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { status: 'archived' },
    });
    expect(archived.statusCode, archived.body).toBe(200);

    const refused = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { title: 'should not persist', status: 'published' },
    });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error).toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
      details: { field: 'status', from: 'archived', to: 'published' },
    });

    const after = await call('GET', `/v1/stores/${storeId}/products/${productId}`, as(A));
    expect(after.json()).toMatchObject({ status: 'archived' });
    expect(after.json().title).not.toBe('should not persist');

    // archived -> draft -> published is the restore path, and publishedAt is never cleared.
    const draft = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { status: 'draft' },
    });
    expect(draft.json().status).toBe('draft');
    const republished = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { status: 'published' },
    });
    expect(republished.statusCode, republished.body).toBe(200);
    expect(republished.json().publishedAt).toBe(draft.json().publishedAt);
  });

  // -------------------------------------------------------------------------
  // Tenancy
  // -------------------------------------------------------------------------

  it("B gets 404 - never 403 - on A's store and on A's product id under B's own store", async () => {
    const throughAStore = await call('GET', `/v1/stores/${storeId}/products`, as(B));
    expect(throughAStore.statusCode).toBe(404);
    expect(throughAStore.json().error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'store not found',
    });

    const read = await call('GET', `/v1/stores/${storeId}/products/${productId}`, as(B));
    expect(read.statusCode).toBe(404);
    const write = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(B),
      payload: { title: 'pwned' },
    });
    expect(write.statusCode).toBe(404);
    const created = await call('POST', `/v1/stores/${storeId}/products`, {
      ...as(B),
      payload: { slug: `squat-${suffix}`, title: 'Squatter', priceMinor: '1' },
    });
    expect(created.statusCode).toBe(404);

    // Under B's OWN store the product id is simply not there: indistinguishable from a random uuid.
    const crossScope = await call('GET', `/v1/stores/${bobStoreId}/products/${productId}`, as(B));
    const missing = await call(
      'GET',
      `/v1/stores/${bobStoreId}/products/00000000-0000-4000-8000-000000000000`,
      as(B),
    );
    expect(crossScope.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(errorWithoutRequestId(crossScope)).toEqual(errorWithoutRequestId(missing));
    // 403 TENANT_SCOPE_VIOLATION is deliberately not used: see the module header.
    expect(crossScope.json().error.code).toBe('NOT_FOUND');

    // A sees no damage.
    const mine = await call('GET', `/v1/stores/${storeId}/products/${productId}`, as(A));
    expect(mine.json().title).not.toBe('pwned');
  });

  it('a member of the organisation can read the catalogue but gets 403 on writes', async () => {
    const read = await call('GET', `/v1/stores/${storeId}/products`, as(M));
    expect(read.statusCode, read.body).toBe(200);

    const create = await call('POST', `/v1/stores/${storeId}/products`, {
      ...as(M),
      payload: { slug: `member-${suffix}`, title: 'Member product', priceMinor: '100' },
    });
    expect(create.statusCode).toBe(403);
    expect(create.json().error).toMatchObject({
      code: 'FORBIDDEN',
      details: { reason: 'manager_role_required', role: 'member' },
    });

    const patch = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(M),
      payload: { title: 'member edit' },
    });
    expect(patch.statusCode).toBe(403);
    expect(patch.json().error.details).toEqual({
      reason: 'manager_role_required',
      role: 'member',
    });
  });

  it('every product route is 401 without a session and 403 without an Origin', async () => {
    const routes: [InjectOptions['method'], string, unknown][] = [
      ['GET', `/v1/stores/${storeId}/products`, undefined],
      ['POST', `/v1/stores/${storeId}/products`, { slug: 'x-y-z', title: 'x', priceMinor: '1' }],
      ['GET', `/v1/stores/${storeId}/products/${productId}`, undefined],
      ['PATCH', `/v1/stores/${storeId}/products/${productId}`, { title: 'x' }],
    ];
    for (const [method, url, payload] of routes) {
      const response = await call(method, url, { payload, remoteAddress: '203.0.113.99' });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
      expect(response.json().error.code).toBe('UNAUTHENTICATED');
    }

    // The CSRF guard is global: a cookie-bearing mutation without a trusted origin is refused.
    const noOrigin = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { title: 'csrf' },
      withOrigin: false,
    });
    expect(noOrigin.statusCode).toBe(403);
    expect(noOrigin.json().error.details).toMatchObject({ reason: 'csrf' });
  });

  // -------------------------------------------------------------------------
  // Validation and pagination
  // -------------------------------------------------------------------------

  it('rejects a duplicate slug with 409 CONFLICT details.field = slug, not a 500', async () => {
    const response = await call('POST', `/v1/stores/${storeId}/products`, {
      ...as(A),
      payload: { slug: `guide-${suffix}`, title: 'Clash', priceMinor: '1' },
    });
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error).toMatchObject({ code: 'CONFLICT', details: { field: 'slug' } });
  });

  it('rejects a decimal price, a negative price and an empty patch body', async () => {
    for (const priceMinor of ['5.00', -1, 1.5]) {
      const response = await call('POST', `/v1/stores/${storeId}/products`, {
        ...as(A),
        payload: { slug: `price-${suffix}`, title: 'Priced', priceMinor },
      });
      expect(response.statusCode, JSON.stringify(priceMinor)).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_FAILED');
    }

    const empty = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: {},
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('paginates with ?limit and ?cursor, clamps an over-large limit and refuses a forged cursor', async () => {
    for (const n of [1, 2, 3]) {
      const created = await call('POST', `/v1/stores/${storeId}/products`, {
        ...as(A),
        payload: { slug: `page-${n}-${suffix}`, title: `Page ${n}`, priceMinor: `${n}00` },
      });
      expect(created.statusCode, created.body).toBe(201);
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const query = cursor === null ? '?limit=2' : `?limit=2&cursor=${encodeURIComponent(cursor)}`;
      const response: LightMyRequestResponse = await call(
        'GET',
        `/v1/stores/${storeId}/products${query}`,
        as(A),
      );
      expect(response.statusCode, response.body).toBe(200);
      const body = response.json() as { items: { id: string }[]; nextCursor: string | null };
      expect(body.items.length).toBeLessThanOrEqual(2);
      seen.push(...body.items.map((item) => item.id));
      cursor = body.nextCursor;
      if (cursor === null) break;
    }
    expect(cursor).toBeNull();
    // Four products exist (the first plus three pages worth) and none was repeated or skipped.
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(4);

    // The repository clamps to PRODUCT_PAGE_LIMIT_MAX, so an over-large limit is not an error.
    const clamped = await call('GET', `/v1/stores/${storeId}/products?limit=5000`, as(A));
    expect(clamped.statusCode, clamped.body).toBe(200);
    expect((clamped.json().items as unknown[]).length).toBe(4);

    for (const bad of ['not-a-cursor', Buffer.from('nope|nope').toString('base64url')]) {
      const response = await call(
        'GET',
        `/v1/stores/${storeId}/products?cursor=${encodeURIComponent(bad)}`,
        as(A),
      );
      expect(response.statusCode, bad).toBe(400);
      expect(response.json().error).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { field: 'cursor' },
      });
    }

    const badLimit = await call('GET', `/v1/stores/${storeId}/products?limit=0`, as(A));
    expect(badLimit.statusCode).toBe(400);

    // A client that always renders both parameters is asking for the first page, not for a 400.
    const empty = await call('GET', `/v1/stores/${storeId}/products?limit=&cursor=`, as(A));
    expect(empty.statusCode, empty.body).toBe(200);
    expect((empty.json().items as unknown[]).length).toBe(4);
  });

  it('refuses a status outside the vocabulary and a non-uuid product id before any query runs', async () => {
    const badStatus = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...as(A),
      payload: { status: 'deleted' },
    });
    expect(badStatus.statusCode).toBe(400);
    expect(badStatus.json().error.code).toBe('VALIDATION_FAILED');

    const badId = await call('GET', `/v1/stores/${storeId}/products/not-a-uuid`, as(A));
    expect(badId.statusCode).toBe(400);
  });
});
