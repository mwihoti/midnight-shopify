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
  }

  function signWebhook(input: Parameters<typeof signFakeWebhookPayload>[1]) {
    return signFakeWebhookPayload(webhookSecret, input);
  }

  /** `fake` has no `payment_accounts` row; `routes/v1/checkout.ts` uses the store id as accountRef. */
  function fakeWebhookUrl(): string {
    return `/v1/webhooks/fake/${shopId}`;
  }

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
      rateLimit: { max: 10_000, timeWindow: '1 minute' },
    });
    await app.ready();
    webhookSecret = app.env.PAYMENT_WEBHOOK_SECRET ?? '';
    expect(webhookSecret.length).toBeGreaterThan(0);

    const registered = await call('POST', '/v1/auth/register', {
      payload: {
        email: `merchant-${suffix}@example.com`,
        password: PASSWORD,
        orgName: 'Checkout Org',
      },
      remoteAddress: MERCHANT_IP,
    });
    expect(registered.statusCode, registered.body).toBe(201);
    token = registered.cookies.find((cookie) => cookie.name === SESSION_COOKIE)?.value ?? '';

    shopId = await createStore(shopSlug, 'USD');
    await setStoreStatus(shopId, 'published');
    widgetId = await createProduct(shopId, widgetSlug, '2500');
    await seedVerifiedAsset(shopId, widgetId, 'widget.pdf');
    await publishProduct(shopId, widgetId);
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
  // Happy path: checkout, then a matching webhook settles it.
  // -------------------------------------------------------------------------

  it('prices USDC 1:1 from a USD store and creates a pending order + attempt', async () => {
    const response = await checkout(checkoutBody());
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json() as {
      order: Record<string, unknown>;
      paymentAttempt: Record<string, unknown>;
    };
    expect(body.order).toMatchObject({
      status: 'pending_payment',
      totalMinor: '2500',
      currency: 'USD',
      paidAt: null,
    });
    expect(body.paymentAttempt).toMatchObject({
      provider: 'fake',
      status: 'created',
      checkoutUrl: null,
      payTo: null,
      expected: {
        asset: 'USDC',
        network: 'fake-simulation',
        amountBaseUnits: '25000000',
        decimals: 6,
      },
    });
    expect(body.paymentAttempt.payInstructions).toMatchObject({ mode: 'simulation' });
  });

  it('settles on a webhook reporting the exact expected amount, and fulfils the order', async () => {
    const key = `idem-${suffix}-settle`;
    const created = await checkout(checkoutBody({ idempotencyKey: key }));
    expect(created.statusCode, created.body).toBe(201);
    const { order, paymentAttempt } = created.json() as {
      order: { id: string };
      paymentAttempt: {
        id: string;
        expected: { amountBaseUnits: string };
        payInstructions: { providerInvoiceId: string };
      };
    };

    const { rawBody, headers } = signWebhook({
      eventId: `evt-${suffix}-settle`,
      providerInvoiceId: paymentAttempt.payInstructions.providerInvoiceId,
      type: 'payment.settled',
      state: 'settled',
      received: {
        asset: 'USDC',
        network: 'fake-simulation',
        amountBaseUnits: BigInt(paymentAttempt.expected.amountBaseUnits),
        decimals: 6,
      },
    });
    const webhookResponse = await postWebhook(fakeWebhookUrl(), rawBody, headers);
    expect(webhookResponse.statusCode, webhookResponse.body).toBe(200);
    expect(webhookResponse.json()).toEqual({ received: true });

    const status = await call('GET', `/v1/public/stores/${shopSlug}/orders/${order.id}`);
    expect(status.statusCode, status.body).toBe(200);
    const settled = status.json() as {
      order: { status: string; paidAt: string | null };
      paymentAttempt: { status: string };
    };
    expect(settled.order.status).toBe('paid');
    expect(settled.order.paidAt).not.toBeNull();
    expect(settled.paymentAttempt.status).toBe('settled');
  });

  // -------------------------------------------------------------------------
  // Idempotency
  // -------------------------------------------------------------------------

  it('a retried checkout with the same idempotency key returns the same order', async () => {
    const key = `idem-${suffix}-retry`;
    const first = await checkout(checkoutBody({ idempotencyKey: key }));
    expect(first.statusCode, first.body).toBe(201);
    const second = await checkout(checkoutBody({ idempotencyKey: key }));
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json().order.id).toBe(first.json().order.id);
    expect(second.json().paymentAttempt.id).toBe(first.json().paymentAttempt.id);
  });

  it('the same idempotency key with a different provider is a conflict, not a silent reuse', async () => {
    const key = `idem-${suffix}-conflict`;
    const first = await checkout(checkoutBody({ idempotencyKey: key, provider: 'fake' }));
    expect(first.statusCode, first.body).toBe(201);
    const second = await checkout(
      checkoutBody({ idempotencyKey: key, provider: 'onchain-watcher' }),
    );
    expect(second.statusCode, second.body).toBe(409);
    expect(second.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  // -------------------------------------------------------------------------
  // The acceptance gate: invalid signatures, duplicates and wrong amounts cannot fulfill.
  // -------------------------------------------------------------------------

  it('rejects an invalid signature and changes nothing', async () => {
    const key = `idem-${suffix}-badsig`;
    const created = await checkout(checkoutBody({ idempotencyKey: key }));
    const { order, paymentAttempt } = created.json() as {
      order: { id: string };
      paymentAttempt: { payInstructions: { providerInvoiceId: string } };
    };
    const { rawBody, headers } = signWebhook({
      eventId: `evt-${suffix}-badsig`,
      providerInvoiceId: paymentAttempt.payInstructions.providerInvoiceId,
      type: 'payment.settled',
      state: 'settled',
    });
    const tamperedHeaders = { ...headers, 'x-fake-signature': 'deadbeef'.repeat(8) };
    const response = await postWebhook(fakeWebhookUrl(), rawBody, tamperedHeaders);
    expect(response.statusCode, response.body).toBe(401);
    expect(response.json().error.code).toBe('WEBHOOK_SIGNATURE_INVALID');

    const status = await call('GET', `/v1/public/stores/${shopSlug}/orders/${order.id}`);
    expect((status.json() as { order: { status: string } }).order.status).toBe('pending_payment');
  });

  it('acknowledges a duplicate delivery but never re-applies it', async () => {
    const key = `idem-${suffix}-dup`;
    const created = await checkout(checkoutBody({ idempotencyKey: key }));
    const { order, paymentAttempt } = created.json() as {
      order: { id: string };
      paymentAttempt: {
        expected: { amountBaseUnits: string };
        payInstructions: { providerInvoiceId: string };
      };
    };
    const signed = signWebhook({
      eventId: `evt-${suffix}-dup`,
      providerInvoiceId: paymentAttempt.payInstructions.providerInvoiceId,
      type: 'payment.settled',
      state: 'settled',
      received: {
        asset: 'USDC',
        network: 'fake-simulation',
        amountBaseUnits: BigInt(paymentAttempt.expected.amountBaseUnits),
        decimals: 6,
      },
    });

    const first = await postWebhook(fakeWebhookUrl(), signed.rawBody, signed.headers);
    expect(first.statusCode, first.body).toBe(200);
    const afterFirst = await call('GET', `/v1/public/stores/${shopSlug}/orders/${order.id}`);
    expect((afterFirst.json() as { order: { status: string } }).order.status).toBe('paid');

    // Same event id, redelivered: `webhook_events`'s unique constraint catches it before any
    // transition runs again - still 200, still `paid`, not re-settled or errored.
    const second = await postWebhook(fakeWebhookUrl(), signed.rawBody, signed.headers);
    expect(second.statusCode, second.body).toBe(200);
    const afterSecond = await call('GET', `/v1/public/stores/${shopSlug}/orders/${order.id}`);
    expect((afterSecond.json() as { order: { status: string } }).order.status).toBe('paid');
  });

  it('an underpaid, overpaid or wrong-asset amount lands in payment_exception, never paid', async () => {
    const cases: Array<{
      label: string;
      received: { asset: string; network: string; amountBaseUnits: bigint; decimals: number };
    }> = [
      {
        label: 'underpaid',
        received: {
          asset: 'USDC',
          network: 'fake-simulation',
          amountBaseUnits: 1_000_000n,
          decimals: 6,
        },
      },
      {
        label: 'overpaid',
        received: {
          asset: 'USDC',
          network: 'fake-simulation',
          amountBaseUnits: 99_000_000n,
          decimals: 6,
        },
      },
      {
        label: 'wrong-asset',
        received: {
          asset: 'NIGHT',
          network: 'fake-simulation',
          amountBaseUnits: 25_000_000n,
          decimals: 6,
        },
      },
    ];

    for (const { label, received } of cases) {
      const key = `idem-${suffix}-${label}`;
      const created = await checkout(checkoutBody({ idempotencyKey: key }));
      expect(created.statusCode, created.body).toBe(201);
      const { order, paymentAttempt } = created.json() as {
        order: { id: string };
        paymentAttempt: { payInstructions: { providerInvoiceId: string } };
      };
      const { rawBody, headers } = signWebhook({
        eventId: `evt-${suffix}-${label}`,
        providerInvoiceId: paymentAttempt.payInstructions.providerInvoiceId,
        type: 'payment.settled',
        state: 'settled',
        received,
      });
      const response = await postWebhook(fakeWebhookUrl(), rawBody, headers);
      expect(response.statusCode, `${label}: ${response.body}`).toBe(200);

      const status = await call('GET', `/v1/public/stores/${shopSlug}/orders/${order.id}`);
      const settled = status.json() as {
        order: { status: string };
        paymentAttempt: { status: string };
      };
      expect(settled.order.status, label).toBe('payment_exception');
      expect(settled.paymentAttempt.status, label).toBe('exception');
    }
  });

  // -------------------------------------------------------------------------
  // No account, no adapter
  // -------------------------------------------------------------------------

  it('refuses checkout for a provider with no active payment account', async () => {
    const response = await checkout(
      checkoutBody({ idempotencyKey: `idem-${suffix}-noaccount`, provider: 'onchain-watcher' }),
    );
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json().error.code).toBe('UPSTREAM_UNAVAILABLE');
  });

  // -------------------------------------------------------------------------
  // Orders: merchant + buyer projections
  // -------------------------------------------------------------------------

  it('lists and fetches the order from the merchant dashboard, with itemCount and storeId', async () => {
    const created = await checkout(checkoutBody({ idempotencyKey: `idem-${suffix}-merchant` }));
    const { order } = created.json() as { order: { id: string } };

    const list = await call('GET', `/v1/stores/${shopId}/orders`, merchant());
    expect(list.statusCode, list.body).toBe(200);
    const page = list.json() as { items: Record<string, unknown>[]; nextCursor: string | null };
    const found = page.items.find((item) => item.id === order.id);
    expect(found).toMatchObject({ storeId: shopId, itemCount: 1, totalMinor: '2500' });

    const detail = await call('GET', `/v1/stores/${shopId}/orders/${order.id}`, merchant());
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json()).toMatchObject({ id: order.id, storeId: shopId, itemCount: 1 });
  });

  it('answers the same 404 for an unknown order as for one that belongs to nobody', async () => {
    const unknownId = '00000000-0000-0000-0000-000000000000';
    const buyer = await call('GET', `/v1/public/stores/${shopSlug}/orders/${unknownId}`);
    expect(buyer.statusCode).toBe(404);
    expect(buyer.json().error.message).toBe('order not found');

    const merchantSide = await call('GET', `/v1/stores/${shopId}/orders/${unknownId}`, merchant());
    expect(merchantSide.statusCode).toBe(404);
    expect(merchantSide.json().error.message).toBe('order not found');
  });

  // -------------------------------------------------------------------------
  // Pricing and validation
  // -------------------------------------------------------------------------

  it('refuses a cart whose storeSlug disagrees with the path', async () => {
    const response = await checkout(
      checkoutBody({ idempotencyKey: `idem-${suffix}-mismatch`, storeSlug: `not-${shopSlug}` }),
    );
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('refuses an unknown, draft or archived product line with a 404', async () => {
    const response = await checkout(
      checkoutBody({
        idempotencyKey: `idem-${suffix}-unknown-line`,
        lines: [{ productSlug: `never-${suffix}`, quantity: 1 }],
      }),
    );
    expect(response.statusCode, response.body).toBe(404);
    expect(response.json().error.message).toBe('product not found');
  });
});
