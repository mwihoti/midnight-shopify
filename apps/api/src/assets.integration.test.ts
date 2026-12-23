/**
 * Integration tests for the M2 asset contract (design §3, §7.1, §7.3) against a real PostgreSQL and
 * a real `fs` storage driver writing real bytes into a temporary directory.
 *
 * What is deliberately exercised end to end rather than mocked:
 *
 * - the whole upload flow a browser performs: `upload-intent` -> `PUT` the bytes to the URL the
 *   intent returned -> `complete`, with the genuine 607-byte PDF fixture Playwright also uses, and
 *   an assertion on the exact SHA-256 the server computes by reading the stored object BACK;
 * - the quarantine branch, with a file whose bytes are an ELF header while the declared type is
 *   `application/pdf`: the row must end up `quarantined` with a machine-readable reason AND the
 *   stored object must be gone;
 * - every refusal of the development sink: a forged token, a replayed nonce, a body over the
 *   ceiling by `content-length` and by the stream, and the route not existing at all under `s3`;
 * - the `503` of design §2.4: with storage unconfigured the asset routes fail and the rest of the
 *   API keeps working.
 *
 * A throw-away database is created on the local Docker Postgres and dropped afterwards; the suite
 * skips loudly when Postgres is unreachable and FAILS when CI is set. Never a hosted URL.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';

import {
  createDb,
  type DbHandle,
  MAX_ASSETS_PER_PRODUCT,
  type ProductAssetRow,
  productAssetsRepository,
  productsRepository,
  runMigrations,
  withStoreScope,
} from '@veilcommerce/db';
import type { StoragePort } from '@veilcommerce/storage';
import { config as loadDotenv } from 'dotenv';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SESSION_COOKIE } from './plugins/session.js';
import { type ApiServer, buildServer } from './server.js';
import { resolveApiStorage } from './storage.js';
import { testEnv } from './test-env.js';

loadDotenv({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

/** Mirrors `.env.example` and `infra/docker-compose.yml` (dev-only credentials). */
const DEFAULT_LOCAL_DATABASE_URL =
  'postgres://veilcommerce:veilcommerce@localhost:5432/veilcommerce';

const adminUrl =
  process.env.DATABASE_URL && process.env.DATABASE_URL.length > 0
    ? process.env.DATABASE_URL
    : DEFAULT_LOCAL_DATABASE_URL;

// Safety net: this suite CREATE/DROPs databases. Only ever against the local compose service.
if (/neon\.tech|vercel|supabase\.co/i.test(adminUrl)) {
  throw new Error(
    '[apps/api assets.integration.test] DATABASE_URL points at a hosted Postgres; the API integration tests only run against the local Docker service.',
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
        ' @veilcommerce/api asset integration tests SKIPPED: Postgres is not reachable.\n' +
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
    '[apps/api assets.integration.test] CI is set but Postgres is not reachable; the M2 asset suite must run in CI.',
  );
}

const ORIGIN = 'http://localhost:3000';
const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_api_assets_test_${suffix}`;
const PASSWORD = 'correct horse battery staple';

/**
 * Dev-only HMAC key for the sink, generated per run. This repository is public: no real secret ever
 * appears in a file, and `STORAGE_SINK_SECRET` only has to be 32+ characters.
 */
const SINK_SECRET = `test-only-sink-secret-${randomBytes(16).toString('hex')}`;

/** Small on purpose, so an "oversized" body is a few kilobytes rather than a megabyte. */
const SINK_MAX_BYTES = 4096;

const FIXTURES = resolve(import.meta.dirname, '../../web/e2e/fixtures');
const SAMPLE_PDF = join(FIXTURES, 'sample-product.pdf');
const DISGUISED_PDF = join(FIXTURES, 'disguised-executable.pdf');
/** Recorded in `apps/web/e2e/fixtures/README.md`; the API must recompute exactly this. */
const SAMPLE_PDF_SHA256 = 'defec04195b9ce9314190ea354231063569a541155b13ff751715893913f65e4';
const SAMPLE_PDF_BYTES = 607;

interface Actor {
  email: string;
  userId: string;
  orgId: string;
  token: string;
}

interface CallOptions {
  token?: string | undefined;
  payload?: unknown;
  headers?: Record<string, string> | undefined;
  withOrigin?: boolean;
}

function sessionCookieOf(response: LightMyRequestResponse) {
  return response.cookies.find((cookie) => cookie.name === SESSION_COOKIE);
}

function errorWithoutRequestId(response: LightMyRequestResponse) {
  const body = response.json() as { error: Record<string, unknown> };
  const { requestId: _requestId, ...rest } = body.error;
  return rest;
}

/**
 * True for the `XX000 tuple concurrently updated` that two concurrent `ALTER ROLE` statements raise.
 * Drizzle wraps the driver error, and the wrapper's own `code` is a drizzle code, so the whole cause
 * chain is walked rather than only `error.cause`.
 */
function isConcurrentCatalogUpdate(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current !== undefined && depth < 6; depth += 1) {
    if (!(current instanceof Error)) break;
    if ((current as { code?: unknown }).code === 'XX000') return true;
    if (current.message.includes('tuple concurrently updated')) return true;
    current = current.cause;
  }
  return false;
}

/** The sink token is the last path segment of `intent.url`; nothing else may parse it. */
function sinkTokenOf(url: string): string {
  const segments = new URL(url).pathname.split('/');
  return segments[segments.length - 1] ?? '';
}

describe.skipIf(!available)('M2 asset routes against real Postgres and the fs driver', () => {
  let admin: ReturnType<typeof postgres>;
  let handle: DbHandle;
  let testDbUrl: string;
  let fsRoot: string;
  let app: ApiServer;
  let port: StoragePort;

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
    });
  }

  async function register(label: string): Promise<Actor> {
    const email = `${label}-${suffix}@example.com`;
    const response = await call('POST', '/v1/auth/register', {
      payload: { email, password: PASSWORD, orgName: `${label.toUpperCase()} Org` },
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json() as { user: { id: string }; org: { id: string } };
    return {
      email,
      userId: body.user.id,
      orgId: body.org.id,
      token: sessionCookieOf(response)?.value ?? '',
    };
  }

  async function createStore(actor: Actor, slug: string): Promise<string> {
    const response = await call('POST', '/v1/stores', {
      token: actor.token,
      payload: { name: `Store ${slug}`, slug },
    });
    expect(response.statusCode, response.body).toBe(201);
    return (response.json() as { id: string }).id;
  }

  /**
   * Products are seeded through the repository under the right scope rather than through the
   * product routes: this suite is about assets, and a failure in a neighbouring route module must
   * not be able to masquerade as an asset failure.
   */
  async function createProduct(storeId: string, slug: string, userId: string): Promise<string> {
    const product = await withStoreScope(handle, storeId, (scope) =>
      productsRepository.create(
        scope,
        { slug, title: `Product ${slug}`, priceMinor: 2500n },
        { userId },
      ),
    );
    return product.id;
  }

  async function assetRow(storeId: string, assetId: string): Promise<ProductAssetRow | null> {
    return withStoreScope(handle, storeId, (scope) =>
      productAssetsRepository.getById(scope, assetId),
    );
  }

  interface IssuedIntent {
    assetId: string;
    version: number;
    url: string;
    maxBytes: number;
    headers: Record<string, string>;
  }

  async function issueIntent(
    actor: Actor,
    storeId: string,
    productId: string,
    body: { fileName: string; contentType: string; sizeBytes: number },
  ): Promise<IssuedIntent> {
    const response = await call(
      'POST',
      `/v1/stores/${storeId}/products/${productId}/assets/upload-intent`,
      { token: actor.token, payload: body },
    );
    expect(response.statusCode, response.body).toBe(201);
    const payload = response.json() as {
      asset: { id: string; version: number; state: string };
      intent: { url: string; maxBytes: number; headers: Record<string, string> };
    };
    return {
      assetId: payload.asset.id,
      version: payload.asset.version,
      url: payload.intent.url,
      maxBytes: payload.intent.maxBytes,
      headers: payload.intent.headers,
    };
  }

  async function putToSink(
    token: string,
    body: Buffer,
    contentType: string,
  ): Promise<LightMyRequestResponse> {
    return app.inject({
      method: 'PUT',
      url: `/v1/uploads/${token}`,
      headers: { 'content-type': contentType },
      payload: body,
    });
  }

  async function completeUpload(
    actor: Actor,
    storeId: string,
    productId: string,
    assetId: string,
  ): Promise<LightMyRequestResponse> {
    return call('POST', `/v1/stores/${storeId}/products/${productId}/assets/${assetId}/complete`, {
      token: actor.token,
    });
  }

  function envFor(overrides: Record<string, string> = {}) {
    return testEnv({
      DATABASE_URL: testDbUrl,
      APP_BASE_URL: ORIGIN,
      REDIS_URL: '',
      STORAGE_DRIVER: 'fs',
      STORAGE_FS_ROOT: fsRoot,
      STORAGE_SINK_SECRET: SINK_SECRET,
      MAX_SINK_UPLOAD_BYTES: String(SINK_MAX_BYTES),
      ...overrides,
    });
  }

  let A: Actor;
  let B: Actor;
  let storeA: string;
  let storeB: string;
  let productA: string;
  let productB: string;
  let pdf: Buffer;
  let disguised: Buffer;

  beforeAll(async () => {
    const { readFile } = await import('node:fs/promises');
    pdf = await readFile(SAMPLE_PDF);
    disguised = await readFile(DISGUISED_PDF);
    expect(pdf.byteLength).toBe(SAMPLE_PDF_BYTES);

    fsRoot = await mkdtemp(join(tmpdir(), 'veilcommerce-assets-'));

    admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`CREATE DATABASE "${testDbName}"`);
    const url = new URL(adminUrl);
    url.pathname = `/${testDbName}`;
    testDbUrl = url.toString();
    handle = createDb(testDbUrl, { max: 3 });
    // Migration 0001 does an unconditional `ALTER ROLE ... BYPASSRLS` on a CLUSTER-wide role, so two
    // vitest files migrating their own throw-away databases at the same moment collide on that one
    // catalogue row: `XX000 tuple concurrently updated`. Retry instead of failing - the conflict is
    // between test databases, not inside one. (The durable fix is to stop running the integration
    // files in parallel; see the follow-up in the M2 report.)
    for (let attempt = 1; ; attempt += 1) {
      try {
        await runMigrations(handle);
        break;
      } catch (error) {
        if (attempt >= 8 || !isConcurrentCatalogUpdate(error)) throw error;
        await new Promise((resolveWait) => setTimeout(resolveWait, 200 * attempt));
      }
    }

    app = await buildServer({
      env: envFor(),
      db: handle,
      rateLimit: { max: 10_000, timeWindow: '1 minute' },
    });
    await app.ready();
    const storage = resolveApiStorage(envFor());
    if (!storage.configured) throw new Error(`storage did not configure: ${storage.reason}`);
    port = storage.port;

    A = await register('ann');
    B = await register('bert');
    storeA = await createStore(A, `ann-${suffix}`);
    storeB = await createStore(B, `bert-${suffix}`);
    productA = await createProduct(storeA, 'guide', A.userId);
    productB = await createProduct(storeB, 'guide', B.userId);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
    if (admin) {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
      await admin.end({ timeout: 2 });
    }
    if (fsRoot) await rm(fsRoot, { recursive: true, force: true });
  }, 60_000);

  // -------------------------------------------------------------------------
  // The happy path, byte for byte
  // -------------------------------------------------------------------------

  it('issues an intent, accepts the bytes through the sink and verifies the real PDF', async () => {
    const issued = await issueIntent(A, storeA, productA, {
      fileName: 'Sample Product (final).pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });
    expect(issued.version).toBe(1);
    expect(issued.url.startsWith(`${ORIGIN}/api/v1/uploads/`)).toBe(true);
    expect(issued.maxBytes).toBe(SINK_MAX_BYTES);
    expect(issued.headers['content-type']).toBe('application/pdf');

    const pending = await assetRow(storeA, issued.assetId);
    expect(pending?.state).toBe('pending');
    expect(pending?.contentHash).toBeNull();
    expect(pending?.sizeBytes).toBeNull();
    // The merchant's original name is kept verbatim; the KEY carries only the sanitised form.
    expect(pending?.fileName).toBe('Sample Product (final).pdf');
    expect(pending?.objectKey).toMatch(/^stores\/.+\/products\/.+\/assets\/.+\/v1\/Sample/);

    const uploaded = await putToSink(sinkTokenOf(issued.url), pdf, 'application/pdf');
    expect(uploaded.statusCode, uploaded.body).toBe(200);
    expect(uploaded.json()).toEqual({
      sizeBytes: SAMPLE_PDF_BYTES,
      contentType: 'application/pdf',
    });

    const completed = await completeUpload(A, storeA, productA, issued.assetId);
    expect(completed.statusCode, completed.body).toBe(200);
    const dto = completed.json() as Record<string, unknown>;
    expect(dto.state).toBe('verified');
    // The authority is the hash the SERVER computed from the stored bytes, not anything a client sent.
    expect(dto.contentHash).toBe(SAMPLE_PDF_SHA256);
    expect(dto.sizeBytes).toBe(String(SAMPLE_PDF_BYTES));
    expect(dto.verifiedAt).toEqual(expect.any(String));
    expect(dto.intentExpiresAt).toBeNull();
    // No object key, in any spelling, in a merchant-facing body either.
    expect(completed.body).not.toMatch(/objectKey|object_key|stores\//);

    const list = await call('GET', `/v1/stores/${storeA}/products/${productA}/assets`, {
      token: A.token,
    });
    expect(list.statusCode).toBe(200);
    const items = (list.json() as { items: { id: string; state: string }[] }).items;
    expect(items.map((item) => item.state)).toContain('verified');
    expect(list.body).not.toMatch(/objectKey|object_key/);
  });

  it('refuses a second complete on an already verified asset with 409', async () => {
    const issued = await issueIntent(A, storeA, productA, {
      fileName: 'again.pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });
    await putToSink(sinkTokenOf(issued.url), pdf, 'application/pdf');
    const first = await completeUpload(A, storeA, productA, issued.assetId);
    expect(first.statusCode).toBe(200);

    const second = await completeUpload(A, storeA, productA, issued.assetId);
    expect(second.statusCode, second.body).toBe(409);
    expect(second.json().error.code).toBe('INVALID_STATE_TRANSITION');
    expect(second.json().error.details).toMatchObject({ from: 'verified', to: 'verified' });
  });

  // -------------------------------------------------------------------------
  // Quarantine (design §3.4 step 4)
  // -------------------------------------------------------------------------

  it('quarantines an ELF disguised as a PDF and deletes the stored object', async () => {
    const issued = await issueIntent(A, storeA, productA, {
      fileName: 'disguised-executable.pdf',
      contentType: 'application/pdf',
      sizeBytes: disguised.byteLength,
    });
    const stored = await putToSink(sinkTokenOf(issued.url), disguised, 'application/pdf');
    expect(stored.statusCode).toBe(200);

    const row = await assetRow(storeA, issued.assetId);
    expect(row).not.toBeNull();
    const objectKey = row?.objectKey ?? '';
    // The bytes really are in storage before `complete` runs.
    expect(await port.head(objectKey)).toMatchObject({ sizeBytes: disguised.byteLength });

    const completed = await completeUpload(A, storeA, productA, issued.assetId);
    expect(completed.statusCode, completed.body).toBe(422);
    expect(completed.json().error.code).toBe('UNPROCESSABLE');
    expect(completed.json().error.details).toMatchObject({
      reason: 'signature_mismatch',
      state: 'quarantined',
    });

    const quarantined = await assetRow(storeA, issued.assetId);
    expect(quarantined?.state).toBe('quarantined');
    expect(quarantined?.quarantineReason).toBe('signature_mismatch');
    expect(quarantined?.contentHash).toBeNull();
    // The object is gone: a refused upload leaves no bytes in the bucket.
    expect(await port.head(objectKey)).toBeNull();
  });

  it('quarantines an object whose stored size is over the ceiling', async () => {
    // Declare a small text file, then store more bytes than the ceiling allows by writing straight
    // through the port - the same situation as an object that reached the bucket out of band.
    const issued = await issueIntent(A, storeA, productA, {
      fileName: 'notes.txt',
      contentType: 'text/plain',
      sizeBytes: 16,
    });
    const row = await assetRow(storeA, issued.assetId);
    const objectKey = row?.objectKey ?? '';
    const token = sinkTokenOf(issued.url);
    const accepted = await putToSink(token, Buffer.from('hello, merchant\n'), 'text/plain');
    expect(accepted.statusCode).toBe(200);

    // Grow the stored object past the ceiling behind the API's back.
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(fsRoot, objectKey), Buffer.alloc(SINK_MAX_BYTES + 1, 0x61));

    const completed = await completeUpload(A, storeA, productA, issued.assetId);
    expect(completed.statusCode, completed.body).toBe(422);
    expect(completed.json().error.details).toMatchObject({ reason: 'too_large' });
    expect((await assetRow(storeA, issued.assetId))?.quarantineReason).toBe('too_large');
    expect(await port.head(objectKey)).toBeNull();
  });

  it('answers 409 when complete runs before any bytes were uploaded', async () => {
    const issued = await issueIntent(A, storeA, productA, {
      fileName: 'never-uploaded.pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });
    const completed = await completeUpload(A, storeA, productA, issued.assetId);
    expect(completed.statusCode, completed.body).toBe(409);
    expect(completed.json().error.details).toMatchObject({ reason: 'object_missing' });
    // Still `pending`: nothing was verified and nothing was quarantined.
    expect((await assetRow(storeA, issued.assetId))?.state).toBe('pending');
  });

  // -------------------------------------------------------------------------
  // Limits
  // -------------------------------------------------------------------------

  it(`refuses the ${MAX_ASSETS_PER_PRODUCT + 1}th asset of a product with 422 asset_limit_reached`, async () => {
    const productId = await createProduct(storeA, `limits-${suffix}`, A.userId);
    for (let index = 0; index < MAX_ASSETS_PER_PRODUCT; index += 1) {
      await issueIntent(A, storeA, productId, {
        fileName: `file-${index}.pdf`,
        contentType: 'application/pdf',
        sizeBytes: SAMPLE_PDF_BYTES,
      });
    }
    const overflow = await call(
      'POST',
      `/v1/stores/${storeA}/products/${productId}/assets/upload-intent`,
      {
        token: A.token,
        payload: { fileName: 'one-too-many.pdf', contentType: 'application/pdf', sizeBytes: 10 },
      },
    );
    expect(overflow.statusCode, overflow.body).toBe(422);
    expect(overflow.json().error.details).toMatchObject({
      reason: 'asset_limit_reached',
      limit: MAX_ASSETS_PER_PRODUCT,
    });
  });

  it('refuses a declared size over the effective ceiling before any row is written', async () => {
    const response = await call(
      'POST',
      `/v1/stores/${storeA}/products/${productA}/assets/upload-intent`,
      {
        token: A.token,
        payload: {
          fileName: 'huge.pdf',
          contentType: 'application/pdf',
          sizeBytes: SINK_MAX_BYTES + 1,
        },
      },
    );
    expect(response.statusCode, response.body).toBe(413);
    expect(response.json().error.details).toMatchObject({ maxBytes: SINK_MAX_BYTES });
  });

  it('rejects a content type outside the allowlist with 400', async () => {
    const response = await call(
      'POST',
      `/v1/stores/${storeA}/products/${productA}/assets/upload-intent`,
      {
        token: A.token,
        payload: {
          fileName: 'payload.exe',
          contentType: 'application/x-msdownload',
          sizeBytes: 10,
        },
      },
    );
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_FAILED');
  });

  // -------------------------------------------------------------------------
  // The development sink (design §7.3)
  // -------------------------------------------------------------------------

  it('refuses a forged sink token and a malformed one, without touching storage', async () => {
    const issued = await issueIntent(A, storeA, productA, {
      fileName: 'forged.pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });
    const token = sinkTokenOf(issued.url);
    // Keep the payload, replace the signature: this is the attack the HMAC exists for.
    const [payload] = token.split('.');
    const forged = `${payload ?? ''}.${Buffer.from(randomBytes(32)).toString('base64url')}`;

    const refused = await putToSink(forged, pdf, 'application/pdf');
    expect(refused.statusCode, refused.body).toBe(401);
    expect(refused.json().error.details).toMatchObject({ reason: 'invalid_signature' });

    const malformed = await putToSink('not-a-token', pdf, 'application/pdf');
    expect(malformed.statusCode).toBe(401);
    expect(malformed.json().error.details).toMatchObject({ reason: 'malformed' });

    // Nothing was stored, so `complete` still reports that no bytes arrived.
    const completed = await completeUpload(A, storeA, productA, issued.assetId);
    expect(completed.statusCode).toBe(409);
  });

  it('refuses a replayed sink token (one nonce, one upload)', async () => {
    const issued = await issueIntent(A, storeA, productA, {
      fileName: 'replay.pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });
    const token = sinkTokenOf(issued.url);
    expect((await putToSink(token, pdf, 'application/pdf')).statusCode).toBe(200);

    const replay = await putToSink(token, pdf, 'application/pdf');
    expect(replay.statusCode, replay.body).toBe(409);
    expect(replay.json().error.details).toMatchObject({ reason: 'nonce_replayed' });
  });

  it('refuses an oversized sink body by content-length and by the stream', async () => {
    const issued = await issueIntent(A, storeA, productA, {
      fileName: 'oversized.pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });
    const token = sinkTokenOf(issued.url);
    const oversized = Buffer.alloc(SINK_MAX_BYTES + 500, 0x41);

    const declared = await putToSink(token, oversized, 'application/pdf');
    expect(declared.statusCode, declared.body).toBe(413);
    expect(declared.json().error.details).toMatchObject({
      reason: 'content_length_exceeds_max',
      maxBytes: SINK_MAX_BYTES,
    });

    // Chunked: no `content-length` at all, so only the streamed length can refuse it.
    const streamed = await app.inject({
      method: 'PUT',
      url: `/v1/uploads/${token}`,
      headers: { 'content-type': 'application/pdf' },
      payload: Readable.from([oversized]),
    });
    expect(streamed.statusCode, streamed.body).toBe(413);

    // Both refusals happened before anything was stored, and the token was never burned.
    const row = await assetRow(storeA, issued.assetId);
    expect(await port.head(row?.objectKey ?? '')).toBeNull();
    expect((await putToSink(token, pdf, 'application/pdf')).statusCode).toBe(200);
  });

  it('is exempt from the CSRF guard: a cookie-carrying PUT with no Origin is still accepted', async () => {
    const issued = await issueIntent(A, storeA, productA, {
      fileName: 'csrf.pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });
    // The same shape on any other mutating route is a 403 `csrf` (see server.test.ts); the sink is
    // listed explicitly in CSRF_EXEMPT_ROUTES because the token, not the cookie, is its credential.
    const response = await app.inject({
      method: 'PUT',
      url: `/v1/uploads/${sinkTokenOf(issued.url)}`,
      headers: { 'content-type': 'application/pdf' },
      cookies: { [SESSION_COOKIE]: A.token },
      payload: pdf,
    });
    expect(response.statusCode, response.body).toBe(200);

    const guarded = await app.inject({
      method: 'POST',
      url: `/v1/stores/${storeA}/products/${productA}/assets/upload-intent`,
      cookies: { [SESSION_COOKIE]: A.token },
      payload: { fileName: 'x.pdf', contentType: 'application/pdf', sizeBytes: 10 },
    });
    expect(guarded.statusCode).toBe(403);
    expect(guarded.json().error.details).toEqual({ reason: 'csrf' });
  });

  // -------------------------------------------------------------------------
  // Tenancy
  // -------------------------------------------------------------------------

  it("answers 404 for another tenant's asset, byte-identically to a missing one", async () => {
    const issued = await issueIntent(A, storeA, productA, {
      fileName: 'private.pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });

    // B names A's asset under B's own store and product: the row is simply not there.
    const cross = await completeUpload(B, storeB, productB, issued.assetId);
    const missing = await completeUpload(
      B,
      storeB,
      productB,
      '00000000-0000-4000-8000-000000000000',
    );
    expect(cross.statusCode).toBe(404);
    expect(errorWithoutRequestId(cross)).toEqual(errorWithoutRequestId(missing));

    // B naming A's store id gets the store 404, with no hint that the store exists.
    const foreignStore = await call('GET', `/v1/stores/${storeA}/products/${productA}/assets`, {
      token: B.token,
    });
    expect(foreignStore.statusCode).toBe(404);
    expect(foreignStore.json().error.message).toBe('store not found');

    // And A's own asset is still untouched and still `pending`.
    expect((await assetRow(storeA, issued.assetId))?.state).toBe('pending');
  });

  it('answers 404 for an unknown product and 403 TENANT_SCOPE_VIOLATION for the wrong product', async () => {
    const other = await createProduct(storeA, `other-${suffix}`, A.userId);
    const issued = await issueIntent(A, storeA, other, {
      fileName: 'elsewhere.pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });

    const unknownProduct = await call(
      'GET',
      `/v1/stores/${storeA}/products/00000000-0000-4000-8000-000000000000/assets`,
      { token: A.token },
    );
    expect(unknownProduct.statusCode).toBe(404);
    expect(unknownProduct.json().error.message).toBe('product not found');

    // Same tenant, wrong product in the path: naming that is not an existence leak.
    const mismatch = await completeUpload(A, storeA, productA, issued.assetId);
    expect(mismatch.statusCode, mismatch.body).toBe(403);
    expect(mismatch.json().error.code).toBe('TENANT_SCOPE_VIOLATION');
    expect(mismatch.json().error.details).toMatchObject({ reason: 'product_mismatch' });
  });

  // -------------------------------------------------------------------------
  // Delete
  // -------------------------------------------------------------------------

  it('deletes a pending asset with its object, and refuses to delete a verified one', async () => {
    const productId = await createProduct(storeA, `deletes-${suffix}`, A.userId);
    const abandoned = await issueIntent(A, storeA, productId, {
      fileName: 'abandoned.pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });
    await putToSink(sinkTokenOf(abandoned.url), pdf, 'application/pdf');
    const abandonedKey = (await assetRow(storeA, abandoned.assetId))?.objectKey ?? '';

    const removed = await call(
      'DELETE',
      `/v1/stores/${storeA}/products/${productId}/assets/${abandoned.assetId}`,
      { token: A.token },
    );
    expect(removed.statusCode, removed.body).toBe(204);
    expect(await assetRow(storeA, abandoned.assetId)).toBeNull();
    expect(await port.head(abandonedKey)).toBeNull();

    const sold = await issueIntent(A, storeA, productId, {
      fileName: 'sold.pdf',
      contentType: 'application/pdf',
      sizeBytes: SAMPLE_PDF_BYTES,
    });
    await putToSink(sinkTokenOf(sold.url), pdf, 'application/pdf');
    expect((await completeUpload(A, storeA, productId, sold.assetId)).statusCode).toBe(200);

    const refused = await call(
      'DELETE',
      `/v1/stores/${storeA}/products/${productId}/assets/${sold.assetId}`,
      { token: A.token },
    );
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.code).toBe('INVALID_STATE_TRANSITION');
    // The bytes of a verified version survive: only a new version may supersede it.
    const key = (await assetRow(storeA, sold.assetId))?.objectKey ?? '';
    expect(await port.head(key)).not.toBeNull();
  });

  // -------------------------------------------------------------------------
  // Driver-dependent wiring (design §2.4, §7.3)
  // -------------------------------------------------------------------------

  it('does not register the sink route at all when the driver is s3', async () => {
    const s3App = await buildServer({
      env: envFor({ STORAGE_DRIVER: 's3' }),
      db: handle,
      logLevel: 'silent',
      rateLimit: { max: 10_000, timeWindow: '1 minute' },
    });
    try {
      await s3App.ready();
      expect(s3App.storage.configured).toBe(true);
      const response = await s3App.inject({
        method: 'PUT',
        url: '/v1/uploads/anything.looking.like.a.token',
        headers: { 'content-type': 'application/pdf', origin: ORIGIN },
        payload: pdf,
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe('NOT_FOUND');
      // The asset routes themselves are registered and working on the durable driver.
      const list = await s3App.inject({
        method: 'GET',
        url: `/v1/stores/${storeA}/products/${productA}/assets`,
        headers: { origin: ORIGIN },
        cookies: { [SESSION_COOKIE]: A.token },
      });
      expect(list.statusCode).toBe(200);
    } finally {
      await s3App.close();
    }
  });

  it('answers 503 naming the configuration when storage is unconfigured, and keeps serving the rest', async () => {
    // `fs` with no STORAGE_SINK_SECRET: the driver cannot mint sink tokens, so no port is built.
    const brokenApp = await buildServer({
      env: envFor({ STORAGE_SINK_SECRET: '' }),
      db: handle,
      logLevel: 'silent',
      rateLimit: { max: 10_000, timeWindow: '1 minute' },
    });
    try {
      await brokenApp.ready();
      expect(brokenApp.storage.configured).toBe(false);

      const intent = await brokenApp.inject({
        method: 'POST',
        url: `/v1/stores/${storeA}/products/${productA}/assets/upload-intent`,
        headers: { origin: ORIGIN },
        cookies: { [SESSION_COOKIE]: A.token },
        payload: { fileName: 'x.pdf', contentType: 'application/pdf', sizeBytes: 10 },
      });
      expect(intent.statusCode, intent.body).toBe(503);
      expect(intent.json().error.code).toBe('UPSTREAM_UNAVAILABLE');
      expect(intent.json().error.details).toMatchObject({ reason: 'storage_not_configured' });
      // The message names the variable to set, and no secret value.
      expect(intent.json().error.message).toContain('STORAGE_SINK_SECRET');

      // ... but only for a caller who can SEE the store. Authorisation runs before the capability
      // check, so a cross-tenant caller still gets the byte-identical 404 of the tenancy tests
      // above: a 503 here would confirm that A's store exists and that only storage is missing.
      for (const url of [
        `/v1/stores/${storeA}/products/${productA}/assets/upload-intent`,
        `/v1/stores/${storeA}/products/${productA}/assets/${randomUUID()}/complete`,
      ]) {
        const crossTenant = await brokenApp.inject({
          method: 'POST',
          url,
          headers: { origin: ORIGIN },
          cookies: { [SESSION_COOKIE]: B.token },
          payload: { fileName: 'x.pdf', contentType: 'application/pdf', sizeBytes: 10 },
        });
        expect(crossTenant.statusCode, `${url}: ${crossTenant.body}`).toBe(404);
        expect(crossTenant.json().error.message).toBe('store not found');
      }
      const crossDelete = await brokenApp.inject({
        method: 'DELETE',
        url: `/v1/stores/${storeA}/products/${productA}/assets/${randomUUID()}`,
        headers: { origin: ORIGIN },
        cookies: { [SESSION_COOKIE]: B.token },
      });
      expect(crossDelete.statusCode, crossDelete.body).toBe(404);
      expect(crossDelete.json().error.message).toBe('store not found');

      // The sink is not registered either (no port to write through).
      const sink = await brokenApp.inject({
        method: 'PUT',
        url: '/v1/uploads/whatever',
        headers: { 'content-type': 'application/pdf' },
        payload: pdf,
      });
      expect(sink.statusCode).toBe(404);

      // ... while the rest of the API is unaffected (design §2.4).
      const meta = await brokenApp.inject({ method: 'GET', url: '/v1/meta' });
      expect(meta.statusCode).toBe(200);
      const stores = await brokenApp.inject({
        method: 'GET',
        url: '/v1/stores',
        headers: { origin: ORIGIN },
        cookies: { [SESSION_COOKIE]: A.token },
      });
      expect(stores.statusCode).toBe(200);
      // Reading the asset LIST is database state, so it keeps working too.
      const list = await brokenApp.inject({
        method: 'GET',
        url: `/v1/stores/${storeA}/products/${productA}/assets`,
        headers: { origin: ORIGIN },
        cookies: { [SESSION_COOKIE]: A.token },
      });
      expect(list.statusCode).toBe(200);
    } finally {
      await brokenApp.close();
    }
  });
});
