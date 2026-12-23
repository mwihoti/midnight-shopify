/**
 * Integration tests for the M2 public storefront routes (design §7.2, §7.4) against a real
 * PostgreSQL, using the same harness as `v1.integration.test.ts`.
 *
 * These are the tests that stand behind the M2 acceptance gate on the API side: an anonymous buyer
 * sees a published product, sees its file as name/size/type text, and gets nothing that could lead
 * to the bytes. Specifically proved here:
 *
 *   - draft and archived PRODUCTS are invisible, with a 404 byte-identical to an unknown slug;
 *   - draft and archived STORES are invisible the same way;
 *   - `GET /v1/public/stores/:slug` (declared in `routes/v1/stores.ts`, because fastify refuses a
 *     duplicate method+path) carries the first page of published products, byte-identical to what
 *     `GET /v1/public/stores/:slug/products` returns, and still no id of any kind;
 *   - a `pending` asset never appears in a public body (only `verified` ones do);
 *   - no public response body contains `object_key`, `objectKey`, a content hash, a store id or a
 *     product id - asserted over every response this file makes, not just the obvious ones;
 *   - the cart quote recomputes every amount from the product rows: a tampered unit price is
 *     rejected outright, a tampered total is ignored, an unpublished line is a 404, and a cart whose
 *     `storeSlug` disagrees with the path is a 400.
 */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

import {
  createDb,
  type DbHandle,
  productAssetsRepository,
  runMigrations,
  withStoreScope,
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
    '[apps/api public-catalog.integration.test] DATABASE_URL points at a hosted Postgres; the API integration tests only run against the local Docker service.',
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
        ' @veilcommerce/api M2 storefront integration tests SKIPPED: Postgres is not reachable.\n' +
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
    '[apps/api public-catalog.integration.test] CI is set but Postgres is not reachable; the M2 storefront suite must run in CI.',
  );
}

const ORIGIN = 'http://localhost:3000';
const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_api_public_test_${suffix}`;
const PASSWORD = 'correct horse battery staple';
const MERCHANT_IP = '203.0.113.21';

interface CallOptions {
  token?: string | undefined;
  payload?: unknown;
  headers?: Record<string, string> | undefined;
  remoteAddress?: string | undefined;
  withOrigin?: boolean;
}

function errorWithoutRequestId(response: LightMyRequestResponse) {
  const body = response.json() as { error: Record<string, unknown> };
  const { requestId: _requestId, ...rest } = body.error;
  return rest;
}

describe.skipIf(!available)('M2 public storefront against real Postgres', () => {
  let admin: ReturnType<typeof postgres>;
  let handle: DbHandle;
  let testDbUrl: string;
  let app: ApiServer;
  let token: string;

  /** Every body a PUBLIC route returned, for the "nothing private anywhere" assertion. */
  const publicBodies: string[] = [];
  /** Server-side ids that must never appear in any of them. */
  const secretIds: string[] = [];

  async function call(
    method: InjectOptions['method'],
    url: string,
    options: CallOptions = {},
  ): Promise<LightMyRequestResponse> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.withOrigin !== false) headers.origin = ORIGIN;
    const response = await app.inject({
      method,
      url,
      headers,
      ...(options.token !== undefined ? { cookies: { [SESSION_COOKIE]: options.token } } : {}),
      ...(options.payload !== undefined ? { payload: options.payload as string } : {}),
      ...(options.remoteAddress !== undefined ? { remoteAddress: options.remoteAddress } : {}),
    });
    if (url.startsWith('/v1/public/')) publicBodies.push(response.body);
    return response;
  }

  /** Authenticated merchant call (store and product setup goes through the real API). */
  function merchant(options: CallOptions = {}): CallOptions {
    return { token, remoteAddress: MERCHANT_IP, ...options };
  }

  async function createStore(slug: string, currency: string): Promise<string> {
    const response = await call('POST', '/v1/stores', {
      ...merchant(),
      payload: { name: slug, slug, currency },
    });
    expect(response.statusCode, response.body).toBe(201);
    const id = response.json().id as string;
    secretIds.push(id);
    return id;
  }

  async function setStoreStatus(id: string, status: string): Promise<void> {
    const response = await call('PATCH', `/v1/stores/${id}`, {
      ...merchant(),
      payload: { status },
    });
    expect(response.statusCode, response.body).toBe(200);
  }

  async function createProduct(
    storeId: string,
    slug: string,
    title: string,
    priceMinor: string,
  ): Promise<string> {
    const response = await call('POST', `/v1/stores/${storeId}/products`, {
      ...merchant(),
      payload: { slug, title, description: `${title} description`, priceMinor },
    });
    expect(response.statusCode, response.body).toBe(201);
    const id = response.json().id as string;
    secretIds.push(id);
    return id;
  }

  /** Seed one asset in a given state; `complete` (routes/v1/assets.ts) is not under test here. */
  async function seedAsset(
    storeId: string,
    productId: string,
    fileName: string,
    verified: boolean,
  ): Promise<void> {
    await withStoreScope(handle, storeId, async (scope) => {
      const version = await productAssetsRepository.nextVersion(scope, productId);
      const pending = await productAssetsRepository.createPending(scope, {
        productId,
        objectKey: `stores/${storeId}/products/${productId}/assets/${randomBytes(8).toString('hex')}/v${version ?? 1}/${fileName}`,
        version: version ?? 1,
        fileName,
        contentType: 'application/pdf',
        intentExpiresAt: new Date(Date.now() + 600_000),
      });
      expect(pending).not.toBeNull();
      if (verified) {
        await productAssetsRepository.markVerified(scope, pending?.id ?? '', {
          contentHash: 'b'.repeat(64),
          sizeBytes: 2048n,
        });
      }
    });
  }

  async function publishProduct(storeId: string, productId: string): Promise<void> {
    const response = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...merchant(),
      payload: { status: 'published' },
    });
    expect(response.statusCode, response.body).toBe(200);
  }

  const shopSlug = `shop-${suffix}`;
  const hiddenSlug = `hidden-${suffix}`;
  const goneSlug = `gone-${suffix}`;
  const guideSlug = `guide-${suffix}`;
  const bundleSlug = `bundle-${suffix}`;
  const draftSlug = `wip-${suffix}`;
  const archivedSlug = `old-${suffix}`;
  let shopId: string;
  let hiddenId: string;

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
      rateLimit: { max: 10_000, timeWindow: '1 minute' },
    });
    await app.ready();

    const registered = await call('POST', '/v1/auth/register', {
      payload: {
        email: `merchant-${suffix}@example.com`,
        password: PASSWORD,
        orgName: 'Storefront Org',
      },
      remoteAddress: MERCHANT_IP,
    });
    expect(registered.statusCode, registered.body).toBe(201);
    token = registered.cookies.find((cookie) => cookie.name === SESSION_COOKIE)?.value ?? '';
    secretIds.push(registered.json().user.id as string, registered.json().org.id as string);

    shopId = await createStore(shopSlug, 'EUR');
    await setStoreStatus(shopId, 'published');

    // Published, with one verified asset and one pending asset that must stay invisible.
    const guideId = await createProduct(shopId, guideSlug, 'The Guide', '2500');
    await seedAsset(shopId, guideId, 'guide.pdf', true);
    await seedAsset(shopId, guideId, 'not-yet.pdf', false);
    await publishProduct(shopId, guideId);

    const bundleId = await createProduct(shopId, bundleSlug, 'The Bundle', '999');
    await seedAsset(shopId, bundleId, 'bundle.zip', true);
    await publishProduct(shopId, bundleId);

    // Draft: never published.
    await createProduct(shopId, draftSlug, 'Work in progress', '100');

    // Archived: published once, then withdrawn.
    const archivedId = await createProduct(shopId, archivedSlug, 'Last year model', '100');
    await seedAsset(shopId, archivedId, 'old.pdf', true);
    await publishProduct(shopId, archivedId);
    const archive = await call('PATCH', `/v1/stores/${shopId}/products/${archivedId}`, {
      ...merchant(),
      payload: { status: 'archived' },
    });
    expect(archive.statusCode, archive.body).toBe(200);

    // A DRAFT store that nonetheless holds a published product: the store gate must hide it.
    hiddenId = await createStore(hiddenSlug, 'EUR');
    const hiddenProductId = await createProduct(hiddenId, `secret-${suffix}`, 'Secret', '5000');
    await seedAsset(hiddenId, hiddenProductId, 'secret.pdf', true);
    await publishProduct(hiddenId, hiddenProductId);

    // A store that was published and then archived.
    const goneId = await createStore(goneSlug, 'EUR');
    await setStoreStatus(goneId, 'published');
    await setStoreStatus(goneId, 'archived');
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
  // Catalogue
  // -------------------------------------------------------------------------

  it('lists only published products, with slug/title/price and no ids', async () => {
    const response = await call('GET', `/v1/public/stores/${shopSlug}/products`);
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as {
      items: Record<string, unknown>[];
      nextCursor: string | null;
    };
    expect(body.nextCursor).toBeNull();
    expect(body.items.map((item) => item.slug)).toEqual([guideSlug, bundleSlug]);
    expect(Object.keys(body.items[0] ?? {}).sort()).toEqual([
      'currency',
      'priceMinor',
      'slug',
      'title',
    ]);
    expect(body.items[0]).toMatchObject({ priceMinor: '2500', currency: 'EUR' });
  });

  it('GET /v1/public/stores/:slug embeds the first page of products, with no id anywhere', async () => {
    const response = await call('GET', `/v1/public/stores/${shopSlug}`);
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as Record<string, unknown>;
    // The key set is the contract (M2 design §7.2 extends this route with a first page of
    // products): no `id`, no `orgId`, no timestamps, and nothing beyond `products` was added.
    expect(Object.keys(body).sort()).toEqual([
      'currency',
      'description',
      'name',
      'products',
      'slug',
      'supportEmail',
      'themeJson',
    ]);

    // Byte-identical to the standalone grid: one shape, one repository, one pagination contract.
    const standalone = await call('GET', `/v1/public/stores/${shopSlug}/products`);
    expect(body.products).toEqual(standalone.json());

    const page = body.products as { items: Record<string, unknown>[]; nextCursor: string | null };
    expect(page.items.map((item) => item.slug)).toEqual([guideSlug, bundleSlug]);
    expect(page.nextCursor).toBeNull();
    expect(Object.keys(page.items[0] ?? {}).sort()).toEqual([
      'currency',
      'priceMinor',
      'slug',
      'title',
    ]);
    // Only published products: the draft and the archived one of the SAME store stay out, which is
    // what proves the embedded read went through `withPublicStoreScope` and not a tenant scope.
    expect(response.body).not.toContain(draftSlug);
    expect(response.body).not.toContain(archivedSlug);
    // No asset metadata at all on the store body - that is the product detail route's job.
    expect(response.body).not.toContain('guide.pdf');
  });

  it('honours ?limit and ?cursor on the embedded page and refuses a forged cursor', async () => {
    const first = await call('GET', `/v1/public/stores/${shopSlug}?limit=1`);
    expect(first.statusCode, first.body).toBe(200);
    const firstPage = first.json().products as {
      items: { slug: string }[];
      nextCursor: string | null;
    };
    expect(firstPage.items.map((item) => item.slug)).toEqual([guideSlug]);
    expect(firstPage.nextCursor).not.toBeNull();

    const second = await call(
      'GET',
      `/v1/public/stores/${shopSlug}?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor ?? '')}`,
    );
    expect(second.statusCode, second.body).toBe(200);
    const secondPage = second.json().products as {
      items: { slug: string }[];
      nextCursor: string | null;
    };
    expect(secondPage.items.map((item) => item.slug)).toEqual([bundleSlug]);
    expect(secondPage.nextCursor).toBeNull();

    // Over-large is clamped to 100 by the repository, empty means "first page", forged is a 400 -
    // exactly as on `/products`, because it is the same `paginationQueryShape`.
    const clamped = await call('GET', `/v1/public/stores/${shopSlug}?limit=9999`);
    expect(clamped.statusCode, clamped.body).toBe(200);
    expect((clamped.json().products.items as unknown[]).length).toBe(2);
    const empty = await call('GET', `/v1/public/stores/${shopSlug}?limit=&cursor=`);
    expect(empty.statusCode, empty.body).toBe(200);
    expect((empty.json().products.items as unknown[]).length).toBe(2);

    const forged = await call('GET', `/v1/public/stores/${shopSlug}?cursor=zzzz`);
    expect(forged.statusCode, forged.body).toBe(400);
    expect(forged.json().error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { field: 'cursor' },
    });
  });

  it('a store with no published product embeds an empty page rather than omitting the field', async () => {
    const emptySlug = `quiet-${suffix}`;
    const emptyId = await createStore(emptySlug, 'USD');
    await setStoreStatus(emptyId, 'published');
    const response = await call('GET', `/v1/public/stores/${emptySlug}`);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().products).toEqual({ items: [], nextCursor: null });
  });

  it('the store route hides draft and archived stores the same way its catalogue does', async () => {
    const draftStore = await call('GET', `/v1/public/stores/${hiddenSlug}`);
    const archivedStore = await call('GET', `/v1/public/stores/${goneSlug}`);
    const unknownStore = await call('GET', `/v1/public/stores/nobody-${suffix}`);
    for (const response of [draftStore, archivedStore, unknownStore]) {
      expect(response.statusCode).toBe(404);
      expect(response.json().error.message).toBe('store not found');
    }
    expect(errorWithoutRequestId(draftStore)).toEqual(errorWithoutRequestId(unknownStore));
    expect(errorWithoutRequestId(archivedStore)).toEqual(errorWithoutRequestId(unknownStore));
  });

  it('paginates the public grid and refuses a forged cursor', async () => {
    const first = await call('GET', `/v1/public/stores/${shopSlug}/products?limit=1`);
    expect(first.statusCode, first.body).toBe(200);
    const firstBody = first.json() as { items: { slug: string }[]; nextCursor: string | null };
    expect(firstBody.items).toHaveLength(1);
    expect(firstBody.nextCursor).not.toBeNull();

    const second = await call(
      'GET',
      `/v1/public/stores/${shopSlug}/products?limit=1&cursor=${encodeURIComponent(firstBody.nextCursor ?? '')}`,
    );
    const secondBody = second.json() as { items: { slug: string }[]; nextCursor: string | null };
    expect(secondBody.items.map((item) => item.slug)).toEqual([bundleSlug]);
    expect(secondBody.nextCursor).toBeNull();

    // Over-large is clamped by the repository, forged is a 400.
    const clamped = await call('GET', `/v1/public/stores/${shopSlug}/products?limit=9999`);
    expect(clamped.statusCode).toBe(200);
    const empty = await call('GET', `/v1/public/stores/${shopSlug}/products?limit=&cursor=`);
    expect(empty.statusCode, empty.body).toBe(200);
    expect((empty.json().items as unknown[]).length).toBe(2);

    const forged = await call('GET', `/v1/public/stores/${shopSlug}/products?cursor=zzzz`);
    expect(forged.statusCode).toBe(400);
    expect(forged.json().error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { field: 'cursor' },
    });
  });

  it('hides draft and archived stores behind the same 404 an unknown slug gets', async () => {
    const draftStore = await call('GET', `/v1/public/stores/${hiddenSlug}/products`);
    const archivedStore = await call('GET', `/v1/public/stores/${goneSlug}/products`);
    const unknownStore = await call('GET', `/v1/public/stores/nobody-${suffix}/products`);
    for (const response of [draftStore, archivedStore, unknownStore]) {
      expect(response.statusCode).toBe(404);
      expect(response.json().error.message).toBe('store not found');
    }
    expect(errorWithoutRequestId(draftStore)).toEqual(errorWithoutRequestId(unknownStore));
    expect(errorWithoutRequestId(archivedStore)).toEqual(errorWithoutRequestId(unknownStore));

    // Not even through the product route of the hidden store.
    const hiddenProduct = await call(
      'GET',
      `/v1/public/stores/${hiddenSlug}/products/secret-${suffix}`,
    );
    expect(hiddenProduct.statusCode).toBe(404);
    expect(errorWithoutRequestId(hiddenProduct)).toEqual(errorWithoutRequestId(unknownStore));
  });

  it('returns the published product with verified asset metadata only, and no private field', async () => {
    const response = await call('GET', `/v1/public/stores/${shopSlug}/products/${guideSlug}`);
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'assets',
      'currency',
      'description',
      'priceMinor',
      'slug',
      'title',
    ]);
    expect(body).toMatchObject({
      slug: guideSlug,
      title: 'The Guide',
      description: 'The Guide description',
      priceMinor: '2500',
      currency: 'EUR',
    });
    // The pending upload is not here; the verified one is, as display text only.
    expect(body.assets).toEqual([
      { fileName: 'guide.pdf', sizeBytes: '2048', contentType: 'application/pdf' },
    ]);
  });

  it('hides draft and archived products behind the same 404 an unknown slug gets', async () => {
    const draft = await call('GET', `/v1/public/stores/${shopSlug}/products/${draftSlug}`);
    const archived = await call('GET', `/v1/public/stores/${shopSlug}/products/${archivedSlug}`);
    const unknown = await call('GET', `/v1/public/stores/${shopSlug}/products/never-${suffix}`);
    for (const response of [draft, archived, unknown]) {
      expect(response.statusCode).toBe(404);
      expect(response.json().error.message).toBe('product not found');
    }
    expect(errorWithoutRequestId(draft)).toEqual(errorWithoutRequestId(unknown));
    expect(errorWithoutRequestId(archived)).toEqual(errorWithoutRequestId(unknown));
  });

  // -------------------------------------------------------------------------
  // Cart quote
  // -------------------------------------------------------------------------

  it('computes the total from the product rows, not from the request', async () => {
    const response = await call('POST', `/v1/public/stores/${shopSlug}/cart/quote`, {
      payload: {
        storeSlug: shopSlug,
        lines: [
          { productSlug: guideSlug, quantity: 2 },
          { productSlug: bundleSlug, quantity: 3 },
        ],
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      storeSlug: shopSlug,
      currency: 'EUR',
      lines: [
        {
          productSlug: guideSlug,
          title: 'The Guide',
          quantity: 2,
          unitPriceMinor: '2500',
          lineTotalMinor: '5000',
        },
        {
          productSlug: bundleSlug,
          title: 'The Bundle',
          quantity: 3,
          unitPriceMinor: '999',
          lineTotalMinor: '2997',
        },
      ],
      subtotalMinor: '7997',
      adjustmentsMinor: '0',
      totalMinor: '7997',
      itemCount: 5,
    });
  });

  it('refuses a line carrying its own price and ignores a tampered top-level total', async () => {
    // `cartLineSchema` is a strictObject: an injected price is rejected, never stripped.
    const tamperedLine = await call('POST', `/v1/public/stores/${shopSlug}/cart/quote`, {
      payload: {
        storeSlug: shopSlug,
        lines: [{ productSlug: guideSlug, quantity: 1, unitPriceMinor: '1' }],
      },
    });
    expect(tamperedLine.statusCode, tamperedLine.body).toBe(400);
    expect(tamperedLine.json().error.code).toBe('VALIDATION_FAILED');

    // A total sent at the top level is not an input at all: the server's own arithmetic answers.
    const tamperedTotal = await call('POST', `/v1/public/stores/${shopSlug}/cart/quote`, {
      payload: {
        storeSlug: shopSlug,
        lines: [{ productSlug: guideSlug, quantity: 1 }],
        subtotalMinor: '1',
        totalMinor: '1',
        currency: 'JPY',
      },
    });
    expect(tamperedTotal.statusCode, tamperedTotal.body).toBe(200);
    expect(tamperedTotal.json()).toMatchObject({
      currency: 'EUR',
      subtotalMinor: '2500',
      totalMinor: '2500',
    });
  });

  it('refuses a draft, archived or unknown line with one indistinguishable 404', async () => {
    const quote = (productSlug: string) =>
      call('POST', `/v1/public/stores/${shopSlug}/cart/quote`, {
        payload: { storeSlug: shopSlug, lines: [{ productSlug, quantity: 1 }] },
      });
    const draft = await quote(draftSlug);
    const archived = await quote(archivedSlug);
    const unknown = await quote(`never-${suffix}`);
    for (const response of [draft, archived, unknown]) {
      expect(response.statusCode, response.body).toBe(404);
      expect(response.json().error).toMatchObject({
        code: 'NOT_FOUND',
        message: 'product not found',
      });
    }
    expect(errorWithoutRequestId(draft)).toEqual(errorWithoutRequestId(unknown));
    expect(errorWithoutRequestId(archived)).toEqual(errorWithoutRequestId(unknown));

    // A published line sharing the cart with a draft one does not get priced either.
    const mixed = await call('POST', `/v1/public/stores/${shopSlug}/cart/quote`, {
      payload: {
        storeSlug: shopSlug,
        lines: [
          { productSlug: guideSlug, quantity: 1 },
          { productSlug: draftSlug, quantity: 1 },
        ],
      },
    });
    expect(mixed.statusCode).toBe(404);
  });

  it('refuses a cart whose storeSlug disagrees with the path, and a hidden store', async () => {
    const mismatch = await call('POST', `/v1/public/stores/${shopSlug}/cart/quote`, {
      payload: { storeSlug: goneSlug, lines: [{ productSlug: guideSlug, quantity: 1 }] },
    });
    expect(mismatch.statusCode, mismatch.body).toBe(400);
    expect(mismatch.json().error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: '/storeSlug' }] },
    });

    const hidden = await call('POST', `/v1/public/stores/${hiddenSlug}/cart/quote`, {
      payload: { storeSlug: hiddenSlug, lines: [{ productSlug: `secret-${suffix}`, quantity: 1 }] },
    });
    expect(hidden.statusCode).toBe(404);
    expect(hidden.json().error.message).toBe('store not found');
  });

  it('refuses an empty cart, a duplicate line and an out-of-range quantity', async () => {
    const bodies = [
      { storeSlug: shopSlug, lines: [] },
      {
        storeSlug: shopSlug,
        lines: [
          { productSlug: guideSlug, quantity: 1 },
          { productSlug: guideSlug, quantity: 1 },
        ],
      },
      { storeSlug: shopSlug, lines: [{ productSlug: guideSlug, quantity: 0 }] },
      { storeSlug: shopSlug, lines: [{ productSlug: guideSlug, quantity: 10_001 }] },
      { storeSlug: shopSlug, lines: [{ productSlug: guideSlug, quantity: 1.5 }] },
    ];
    for (const payload of bodies) {
      const response = await call('POST', `/v1/public/stores/${shopSlug}/cart/quote`, { payload });
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_FAILED');
    }
  });

  it('the cart quote is a mutating route, so the global CSRF guard covers it', async () => {
    const response = await call('POST', `/v1/public/stores/${shopSlug}/cart/quote`, {
      payload: { storeSlug: shopSlug, lines: [{ productSlug: guideSlug, quantity: 1 }] },
      headers: { 'sec-fetch-site': 'cross-site' },
      withOrigin: false,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.details).toMatchObject({ reason: 'csrf' });
  });

  // -------------------------------------------------------------------------
  // The gate: nothing private in any public body
  // -------------------------------------------------------------------------

  it('no public response body contains an object key, a hash or any server-side id', async () => {
    expect(publicBodies.length).toBeGreaterThan(15);
    const all = publicBodies.join('\n');
    for (const forbidden of ['object_key', 'objectKey', 'contentHash', 'content_hash', 'storeId']) {
      expect(all, forbidden).not.toContain(forbidden);
    }
    // The sha-256 the server computed, the bucket prefix and every uuid it knows.
    expect(all).not.toContain('b'.repeat(64));
    expect(all).not.toContain('stores/');
    for (const id of secretIds) {
      expect(all, id).not.toContain(id);
    }
    expect(secretIds.length).toBeGreaterThan(5);
  });
});
