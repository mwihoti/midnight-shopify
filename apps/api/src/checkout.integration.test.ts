/**
 * Integration tests for the M3 checkout / webhook / order routes (plan section 6) against a real
 * PostgreSQL, using the same harness as `public-catalog.integration.test.ts`.
 *
 * These stand behind the M3 acceptance gate: "Real sandbox payment settles; invalid/duplicate
 * webhooks and incorrect amounts cannot fulfill." The `fake` adapter is the only one this
 * environment can exercise end-to-end (no live Request Network / onchain RPC / Midnight indexer is
 * reachable here - see `docs/M3_REPORT.md`), so it stands in for "a real sandbox payment" below:
 * the pipeline it proves (checkout -> signed webhook -> settlement) is the SAME pipeline every other
 * adapter feeds through `decideSettlement` and the repository `transition` guards.
 *
 * Specifically proved here:
 *   - checkout creates an order + payment attempt, prices USDC 1:1 from a USD store, and a matching
 *     signed webhook settles both;
 *   - a retried checkout with the same idempotency key returns the SAME order, never a second one;
 *     the same key with a different provider is a 409, not a silent overwrite;
 *   - an invalid webhook signature changes nothing and is rejected before anything is persisted;
 *   - a duplicate webhook delivery (same event id) is acknowledged but re-applies nothing;
 *   - an amount that does not exactly match `expected` can only ever reach `payment_exception`,
 *     never `paid` - underpaid, overpaid and wrong-asset all land there;
 *   - checkout refuses a provider with no active payment account (503) before ever calling an
 *     adapter;
 *   - the merchant order list/detail and the buyer order-status route all project what the schema
 *     allows and nothing else.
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
import { signFakeWebhookPayload } from '@veilcommerce/payments';
import { config as loadDotenv } from 'dotenv';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SESSION_COOKIE } from './plugins/session.js';
import { type ApiServer, buildServer } from './server.js';
import { testEnv } from './test-env.js';

loadDotenv({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

const DEFAULT_LOCAL_DATABASE_URL =
  'postgres://veilcommerce:veilcommerce@localhost:5432/veilcommerce';

const adminUrl =
  process.env.DATABASE_URL && process.env.DATABASE_URL.length > 0
    ? process.env.DATABASE_URL
    : DEFAULT_LOCAL_DATABASE_URL;

if (/neon\.tech|vercel|supabase\.co/i.test(adminUrl)) {
  throw new Error(
    '[apps/api checkout.integration.test] DATABASE_URL points at a hosted Postgres; the API integration tests only run against the local Docker service.',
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
        ' @veilcommerce/api M3 checkout integration tests SKIPPED: Postgres is not reachable.\n' +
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
    '[apps/api checkout.integration.test] CI is set but Postgres is not reachable; the M3 checkout suite must run in CI.',
  );
}

const ORIGIN = 'http://localhost:3000';
const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_api_checkout_test_${suffix}`;
const PASSWORD = 'correct horse battery staple';
const MERCHANT_IP = '203.0.113.22';

interface CallOptions {
  token?: string | undefined;
  payload?: unknown;
  headers?: Record<string, string> | undefined;
  remoteAddress?: string | undefined;
  withOrigin?: boolean;
}

describe.skipIf(!available)('M3 checkout / webhooks / orders against real Postgres', () => {
  let admin: ReturnType<typeof postgres>;
  let handle: DbHandle;
  let testDbUrl: string;
  let app: ApiServer;
  let token: string;
  let webhookSecret: string;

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

  function merchant(options: CallOptions = {}): CallOptions {
    return { token, remoteAddress: MERCHANT_IP, ...options };
  }

  /** A real provider webhook carries no session cookie and no browser fetch metadata. */
  async function postWebhook(
    url: string,
    rawBody: Buffer,
    headers: Record<string, string>,
  ): Promise<LightMyRequestResponse> {
    return app.inject({ method: 'POST', url, headers, payload: rawBody });
  }

  async function createStore(slug: string, currency: string): Promise<string> {
    const response = await call('POST', '/v1/stores', {
      ...merchant(),
      payload: { name: slug, slug, currency },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().id as string;
  }

  async function setStoreStatus(id: string, status: string): Promise<void> {
    const response = await call('PATCH', `/v1/stores/${id}`, {
      ...merchant(),
      payload: { status },
    });
    expect(response.statusCode, response.body).toBe(200);
  }

  async function createProduct(storeId: string, slug: string, priceMinor: string): Promise<string> {
    const response = await call('POST', `/v1/stores/${storeId}/products`, {
      ...merchant(),
      payload: { slug, title: slug, description: `${slug} description`, priceMinor },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().id as string;
  }

  /** Seeds a verified asset directly, exactly like `public-catalog.integration.test.ts`'s
   * `seedAsset` - checkout only needs a published product's precondition (>= 1 verified asset)
   * satisfied, not the full upload-intent / sink / complete flow `assets.integration.test.ts`
   * exercises on its own. */
  async function seedVerifiedAsset(
    storeId: string,
    productId: string,
    fileName: string,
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
      await productAssetsRepository.markVerified(scope, pending?.id ?? '', {
        contentHash: 'c'.repeat(64),
        sizeBytes: 1024n,
      });
    });
  }

  async function publishProduct(storeId: string, productId: string): Promise<void> {
    const response = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
      ...merchant(),
      payload: { status: 'published' },
    });
    expect(response.statusCode, response.body).toBe(200);
  }

  let shopId: string;
  const shopSlug = `checkout-shop-${suffix}`;
  let widgetId: string;
  const widgetSlug = `widget-${suffix}`;

  function checkoutBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      storeSlug: shopSlug,
      lines: [{ productSlug: widgetSlug, quantity: 1 }],
      customerEmail: `buyer-${suffix}@example.com`,
      provider: 'fake',
      returnUrl: 'https://buyer.example.com/return',
      cancelUrl: 'https://buyer.example.com/cancel',
      idempotencyKey: `idem-${suffix}-${Math.random().toString(36).slice(2)}`,
      ...overrides,
    };
  }

  function checkout(body: Record<string, unknown>) {
    return call('POST', `/v1/public/stores/${shopSlug}/checkout`, { payload: body });
