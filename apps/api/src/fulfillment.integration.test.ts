/**
 * Integration tests for the M4 fulfilment pipeline (docs/M4_DESIGN.md) against a real PostgreSQL,
 * using the same harness as `checkout.integration.test.ts`.
 *
 * These stand behind the M4 acceptance gate: "a settled order delivers once logically; failure/
 * retry and expired/unauthorized links are tested." Specifically proved here, driving entirely
 * through HTTP routes plus direct repository reads for assertions:
 *
 *   - a settled webhook (reusing the exact checkout -> webhook pattern from
 *     checkout.integration.test.ts) creates exactly one `active` entitlement per purchased unit and
 *     exactly two outbox rows (`send_order_email`, `deliver_order`);
 *   - calling `fulfillmentRepository.fulfillOrder` a second time for the same order creates NO
 *     additional entitlements and NO additional outbox rows - "a settled order delivers once
 *     logically";
 *   - the merchant exception-resolution route (`confirm_paid`, `cancel`, the 409 outside
 *     `payment_exception`, and the 403 for a non-manager member);
 *   - the merchant refund route (`request` -> `confirm` revokes every entitlement; `reject`; a
 *     disallowed `confirm` from `none` is a 409) and that a revoked entitlement disappears from the
 *     buyer's `downloads` projection;
 *   - the buyer-facing download route (`GET /v1/public/downloads/:token`): a real byte round-trip,
 *     an unknown token, a single-use token exhausted after one redemption, an already-expired
 *     token, and a token whose owning entitlement was later revoked by a refund - every failure
 *     answers the byte-identical 404.
 *
 * `seedVerifiedAssetWithBytes` seeds REAL bytes through the `fs` storage driver's own
 * `createUploadIntent` / `acceptSinkUpload` methods (the exact pair the dev upload sink route calls
 * - docs/M4_DESIGN.md §5 and `assets.integration.test.ts`), rather than only writing the
 * `product_assets` metadata row the way `checkout.integration.test.ts`'s own `seedVerifiedAsset`
 * does: the download-route tests need the stored object to actually exist so the byte-for-byte
 * assertion is real, not merely a shape assertion.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  createDb,
  type DbHandle,
  downloadTokensRepository,
  entitlementsRepository,
  fulfillmentRepository,
  memberships,
  ordersRepository,
  outboxJobs,
  productAssetsRepository,
  runMigrations,
  withServiceScope,
  withStoreScope,
} from '@veilcommerce/db';
import { signFakeWebhookPayload } from '@veilcommerce/payments';
import { config as loadDotenv } from 'dotenv';
import { eq, and } from 'drizzle-orm';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SESSION_COOKIE } from './plugins/session.js';
import { type ApiServer, buildServer } from './server.js';
import { resolveApiStorage, sinkPortOf } from './storage.js';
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
    '[apps/api fulfillment.integration.test] DATABASE_URL points at a hosted Postgres; the API integration tests only run against the local Docker service.',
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
        ' @veilcommerce/api M4 fulfillment integration tests SKIPPED: Postgres is not reachable.\n' +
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
    '[apps/api fulfillment.integration.test] CI is set but Postgres is not reachable; the M4 suite must run in CI.',
  );
}

const ORIGIN = 'http://localhost:3000';
const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_api_fulfillment_test_${suffix}`;
const PASSWORD = 'correct horse battery staple';
const MERCHANT_IP = '203.0.113.33';

interface CallOptions {
  token?: string | undefined;
  payload?: unknown;
  headers?: Record<string, string> | undefined;
  remoteAddress?: string | undefined;
  withOrigin?: boolean;
}

describe.skipIf(!available)(
  'M4 fulfilment / exceptions / refunds / downloads against real Postgres',
  () => {
    let admin: ReturnType<typeof postgres>;
    let handle: DbHandle;
    let testDbUrl: string;
    let fsRoot: string;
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

    async function postWebhook(
      url: string,
      rawBody: Buffer,
      headers: Record<string, string>,
    ): Promise<LightMyRequestResponse> {
      return app.inject({ method: 'POST', url, headers, payload: rawBody });
    }

    function fakeWebhookUrl(): string {
      return `/v1/webhooks/fake/${shopId}`;
    }

    function signWebhook(input: Parameters<typeof signFakeWebhookPayload>[1]) {
      return signFakeWebhookPayload(webhookSecret, input);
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

    async function createProduct(
      storeId: string,
      slug: string,
      priceMinor: string,
    ): Promise<string> {
      const response = await call('POST', `/v1/stores/${storeId}/products`, {
        ...merchant(),
        payload: { slug, title: slug, description: `${slug} description`, priceMinor },
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json().id as string;
    }

    async function publishProduct(storeId: string, productId: string): Promise<void> {
      const response = await call('PATCH', `/v1/stores/${storeId}/products/${productId}`, {
        ...merchant(),
        payload: { status: 'published' },
      });
      expect(response.statusCode, response.body).toBe(200);
    }

    /**
     * Seeds a verified asset with REAL bytes, stored through the `fs` driver's own
     * `createUploadIntent` / `acceptSinkUpload` pair - the exact methods the dev upload sink route
     * calls (`assets.integration.test.ts`'s own pattern) - rather than only the metadata row
     * `checkout.integration.test.ts`'s `seedVerifiedAsset` writes. Returns the bytes so the download
     * route tests can assert on them byte-for-byte.
     */
    async function seedVerifiedAssetWithBytes(
      storeId: string,
      productId: string,
      fileName: string,
      contentType: string,
      bytes: Buffer,
    ): Promise<void> {
      const sinkPort = sinkPortOf(storage);
      if (!sinkPort)
        throw new Error('fulfillment.integration.test: storage sink port not available');
      await withStoreScope(handle, storeId, async (scope) => {
        const version = await productAssetsRepository.nextVersion(scope, productId);
        const objectKey = `stores/${storeId}/products/${productId}/assets/${randomBytes(8).toString('hex')}/v${version ?? 1}/${fileName}`;
        const pending = await productAssetsRepository.createPending(scope, {
          productId,
          objectKey,
          version: version ?? 1,
          fileName,
          contentType,
          intentExpiresAt: new Date(Date.now() + 600_000),
        });
        expect(pending).not.toBeNull();

        const intent = await sinkPort.createUploadIntent({
          key: objectKey,
          contentType,
          sizeBytes: bytes.byteLength,
        });
        const segments = new URL(intent.url).pathname.split('/');
        const sinkToken = segments[segments.length - 1] ?? '';
        await sinkPort.acceptSinkUpload(sinkToken, bytes);

        await productAssetsRepository.markVerified(scope, pending?.id ?? '', {
          contentHash: createHash('sha256').update(bytes).digest('hex'),
          sizeBytes: BigInt(bytes.byteLength),
        });
      });
    }

    let shopId: string;
    let mainOrgId: string;
    const shopSlug = `fulfill-shop-${suffix}`;
    let widgetId: string;
    const widgetSlug = `widget-${suffix}`;
    let storage: ReturnType<typeof resolveApiStorage>;
    let assetBytes: Buffer;
    let orderCounter = 0;

    function checkoutBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      orderCounter += 1;
      return {
        storeSlug: shopSlug,
        lines: [{ productSlug: widgetSlug, quantity: 1 }],
        customerEmail: `buyer-${suffix}-${orderCounter}@example.com`,
        provider: 'fake',
        returnUrl: 'https://buyer.example.com/return',
        cancelUrl: 'https://buyer.example.com/cancel',
        idempotencyKey: `idem-${suffix}-${orderCounter}-${Math.random().toString(36).slice(2)}`,
        ...overrides,
      };
    }

    function checkout(body: Record<string, unknown>) {
      return call('POST', `/v1/public/stores/${shopSlug}/checkout`, { payload: body });
    }

    /** Checks out and settles via a webhook reporting exactly the expected amount. Returns the order id. */
    async function checkoutAndSettle(overrides: Record<string, unknown> = {}): Promise<{
      orderId: string;
    }> {
      const created = await checkout(checkoutBody(overrides));
      expect(created.statusCode, created.body).toBe(201);
      const { order, paymentAttempt } = created.json() as {
        order: { id: string };
        paymentAttempt: {
          expected: { amountBaseUnits: string };
          payInstructions: { providerInvoiceId: string };
        };
      };
      const { rawBody, headers } = signWebhook({
        eventId: `evt-${suffix}-${randomBytes(4).toString('hex')}`,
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
      return { orderId: order.id };
    }

    /** Checks out and settles with an underpaid amount, landing the order in `payment_exception`. */
    async function checkoutAndUnderpay(overrides: Record<string, unknown> = {}): Promise<{
      orderId: string;
      underpaidAmount: string;
    }> {
      const created = await checkout(checkoutBody(overrides));
      expect(created.statusCode, created.body).toBe(201);
      const { order, paymentAttempt } = created.json() as {
        order: { id: string };
        paymentAttempt: { payInstructions: { providerInvoiceId: string } };
      };
      const underpaidAmount = 1_000_000n;
      const { rawBody, headers } = signWebhook({
        eventId: `evt-${suffix}-${randomBytes(4).toString('hex')}`,
        providerInvoiceId: paymentAttempt.payInstructions.providerInvoiceId,
        type: 'payment.settled',
        state: 'settled',
        received: {
          asset: 'USDC',
          network: 'fake-simulation',
          amountBaseUnits: underpaidAmount,
          decimals: 6,
        },
      });
      const webhookResponse = await postWebhook(fakeWebhookUrl(), rawBody, headers);
      expect(webhookResponse.statusCode, webhookResponse.body).toBe(200);
      const status = await call('GET', `/v1/public/stores/${shopSlug}/orders/${order.id}`);
      expect((status.json() as { order: { status: string } }).order.status).toBe(
        'payment_exception',
      );
      return { orderId: order.id, underpaidAmount: underpaidAmount.toString() };
    }

    async function entitlementsForOrder(orderId: string) {
      return withServiceScope(handle, async (scope) => {
        const items = await ordersRepository.getItemsForOrder(scope, orderId, shopId);
        return entitlementsRepository.listByOrderItemIds(
          scope,
          shopId,
          items.map((item) => item.id),
        );
      });
    }

    async function outboxRowsForOrder(orderId: string) {
      return withServiceScope(handle, (scope) =>
        scope.tx
          .select()
          .from(outboxJobs)
          .where(and(eq(outboxJobs.storeId, shopId), eq(outboxJobs.eventId, orderId))),
      );
    }

    beforeAll(async () => {
      admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
      await admin.unsafe(`CREATE DATABASE "${testDbName}"`);
      const url = new URL(adminUrl);
      url.pathname = `/${testDbName}`;
      testDbUrl = url.toString();
      handle = createDb(testDbUrl, { max: 3 });
      await runMigrations(handle);

      fsRoot = await mkdtemp(join(tmpdir(), 'veilcommerce-fulfillment-'));
      const env = testEnv({
        DATABASE_URL: testDbUrl,
        APP_BASE_URL: ORIGIN,
        REDIS_URL: '',
        STORAGE_DRIVER: 'fs',
        STORAGE_FS_ROOT: fsRoot,
      });

      app = await buildServer({
        env,
        db: handle,
        rateLimit: { max: 10_000, timeWindow: '1 minute' },
      });
      await app.ready();
      webhookSecret = app.env.PAYMENT_WEBHOOK_SECRET ?? '';
      expect(webhookSecret.length).toBeGreaterThan(0);

      storage = resolveApiStorage(env);
      if (!storage.configured) throw new Error(`storage did not configure: ${storage.reason}`);

      const registered = await call('POST', '/v1/auth/register', {
        payload: {
          email: `merchant-${suffix}@example.com`,
          password: PASSWORD,
          orgName: 'Fulfillment Org',
        },
        remoteAddress: MERCHANT_IP,
      });
      expect(registered.statusCode, registered.body).toBe(201);
      token = registered.cookies.find((cookie) => cookie.name === SESSION_COOKIE)?.value ?? '';
      mainOrgId = (registered.json() as { org: { id: string } }).org.id;

      shopId = await createStore(shopSlug, 'USD');
      await setStoreStatus(shopId, 'published');
      widgetId = await createProduct(shopId, widgetSlug, '2500');
      assetBytes = Buffer.from('%PDF-1.4 fulfillment test fixture bytes, not a real PDF\n');
      await seedVerifiedAssetWithBytes(
        shopId,
        widgetId,
        'widget.pdf',
        'application/pdf',
        assetBytes,
      );
      await publishProduct(shopId, widgetId);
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
    // Fulfilment: one entitlement per unit, two outbox rows, and "delivers once logically".
    // -------------------------------------------------------------------------

    it('a settled webhook creates one active entitlement per unit and exactly two outbox rows', async () => {
      const { orderId } = await checkoutAndSettle({
        lines: [{ productSlug: widgetSlug, quantity: 2 }],
      });

      const entitlements = await entitlementsForOrder(orderId);
      expect(entitlements).toHaveLength(2);
      for (const entitlement of entitlements) expect(entitlement.state).toBe('active');

      const outboxRows = await outboxRowsForOrder(orderId);
      const types = outboxRows.map((row) => row.type).sort();
      expect(types).toEqual(['deliver_order', 'send_order_email']);
    });

    it('calling fulfillOrder a second time mints no additional entitlements or outbox rows', async () => {
      const { orderId } = await checkoutAndSettle();
      const before = await entitlementsForOrder(orderId);
      const outboxBefore = await outboxRowsForOrder(orderId);
      expect(before).toHaveLength(1);
      expect(outboxBefore).toHaveLength(2);

      // Simulates a duplicate trigger (a webhook retry racing the reconciliation sweep, both
      // reaching the same already-settled order): `fulfillOrder` must be safe to call again.
      await withServiceScope(handle, (scope) =>
        fulfillmentRepository.fulfillOrder(scope, shopId, orderId),
      );

      const after = await entitlementsForOrder(orderId);
      const outboxAfter = await outboxRowsForOrder(orderId);
      expect(after).toHaveLength(1);
      expect(after[0]?.id).toBe(before[0]?.id);
      expect(outboxAfter).toHaveLength(2);
    });

    // -------------------------------------------------------------------------
    // Exception resolution (docs/M4_DESIGN.md §6, docs/THREAT_MODEL.md §8/boundary 12).
    // -------------------------------------------------------------------------

    it('confirm_paid resolves the exception, settles the order and fulfils it', async () => {
      const { orderId, underpaidAmount } = await checkoutAndUnderpay();

      const response = await call('POST', `/v1/stores/${shopId}/orders/${orderId}/exception`, {
        ...merchant(),
        payload: { decision: 'confirm_paid', settledAmount: underpaidAmount },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ status: 'paid' });

      const buyerView = await call('GET', `/v1/public/stores/${shopSlug}/orders/${orderId}`);
      expect((buyerView.json() as { order: { status: string } }).order.status).toBe('paid');
      expect(
        (buyerView.json() as { paymentAttempt: { status: string } }).paymentAttempt.status,
      ).toBe('settled');

      const entitlements = await entitlementsForOrder(orderId);
      expect(entitlements.length).toBeGreaterThan(0);
      const outboxRows = await outboxRowsForOrder(orderId);
      expect(outboxRows.length).toBe(2);
    });

    it('cancel fails the attempt and cancels the order, with no entitlements or outbox rows', async () => {
      const { orderId } = await checkoutAndUnderpay();

      const response = await call('POST', `/v1/stores/${shopId}/orders/${orderId}/exception`, {
        ...merchant(),
        payload: { decision: 'cancel' },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ status: 'cancelled' });

      const buyerView = await call('GET', `/v1/public/stores/${shopSlug}/orders/${orderId}`);
      expect((buyerView.json() as { order: { status: string } }).order.status).toBe('cancelled');
      expect(
        (buyerView.json() as { paymentAttempt: { status: string } }).paymentAttempt.status,
      ).toBe('failed');

      expect(await entitlementsForOrder(orderId)).toHaveLength(0);
      expect(await outboxRowsForOrder(orderId)).toHaveLength(0);
    });

    it('refuses to resolve an exception on an order that is not in payment_exception', async () => {
      const created = await checkout(checkoutBody());
      expect(created.statusCode, created.body).toBe(201);
      const { order } = created.json() as { order: { id: string } };

      const response = await call('POST', `/v1/stores/${shopId}/orders/${order.id}/exception`, {
        ...merchant(),
        payload: { decision: 'cancel' },
      });
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().error.code).toBe('INVALID_STATE_TRANSITION');
    });

    it('refuses a non-manager member with 403', async () => {
      const { orderId } = await checkoutAndUnderpay();

      // No HTTP invite/membership route exists yet (checked apps/api/src/routes/v1: only
      // auth/stores/products/assets/checkout/orders/webhooks/payment-accounts/uploads/meta). A
      // second real user is registered through the HTTP route, then given a non-manager membership
      // on the TARGET org directly through the already-exported `memberships` schema table under
      // `withServiceScope` - the same "seed a shape no HTTP route produces" pattern
      // `payment-sweep.integration.test.ts` already uses for orders/attempts.
      const memberEmail = `member-${suffix}@example.com`;
      const registeredMember = await call('POST', '/v1/auth/register', {
        payload: { email: memberEmail, password: PASSWORD, orgName: 'Member Org' },
        remoteAddress: MERCHANT_IP,
      });
      expect(registeredMember.statusCode, registeredMember.body).toBe(201);
      const memberToken =
        registeredMember.cookies.find((cookie) => cookie.name === SESSION_COOKIE)?.value ?? '';
      const memberUserId = (registeredMember.json() as { user: { id: string } }).user.id;

      await withServiceScope(handle, (scope) =>
        scope.tx
          .insert(memberships)
          .values({ orgId: mainOrgId, userId: memberUserId, role: 'member' }),
      );

      const response = await call('POST', `/v1/stores/${shopId}/orders/${orderId}/exception`, {
        token: memberToken,
        remoteAddress: MERCHANT_IP,
        payload: { decision: 'cancel' },
      });
      expect(response.statusCode, response.body).toBe(403);
    });

    // -------------------------------------------------------------------------
    // Refunds (docs/M4_DESIGN.md §6).
    // -------------------------------------------------------------------------

    it('request -> confirm revokes every entitlement and empties the buyer downloads projection', async () => {
      const { orderId } = await checkoutAndSettle();

      const requested = await call('POST', `/v1/stores/${shopId}/orders/${orderId}/refund`, {
        ...merchant(),
        payload: { action: 'request' },
      });
      expect(requested.statusCode, requested.body).toBe(200);
      expect(requested.json()).toMatchObject({ refundStatus: 'refund_pending' });

      const confirmed = await call('POST', `/v1/stores/${shopId}/orders/${orderId}/refund`, {
        ...merchant(),
        payload: { action: 'confirm' },
      });
      expect(confirmed.statusCode, confirmed.body).toBe(200);
      expect(confirmed.json()).toMatchObject({ refundStatus: 'refunded' });

      const entitlements = await entitlementsForOrder(orderId);
      expect(entitlements.length).toBeGreaterThan(0);
      for (const entitlement of entitlements) expect(entitlement.state).toBe('revoked');

      // Simulate what the worker's `processDeliverOrder` would already have done (the API-only
      // harness here never runs the worker) so the "even if fulfilled" case is actually exercised:
      // a fulfilled-but-fully-revoked order must still show no downloads.
      await withServiceScope(handle, (scope) =>
        ordersRepository.transition(scope, orderId, 'fulfilled', {}, shopId),
      );
      const buyerView = await call('GET', `/v1/public/stores/${shopSlug}/orders/${orderId}`);
      expect(buyerView.statusCode, buyerView.body).toBe(200);
      expect((buyerView.json() as { order: { status: string } }).order.status).toBe('fulfilled');
      expect((buyerView.json() as { downloads: unknown[] }).downloads).toEqual([]);
    });

    it('reject moves refund_pending back to refund_rejected', async () => {
      const { orderId } = await checkoutAndSettle();

      const requested = await call('POST', `/v1/stores/${shopId}/orders/${orderId}/refund`, {
        ...merchant(),
        payload: { action: 'request' },
      });
      expect(requested.statusCode, requested.body).toBe(200);

      const rejected = await call('POST', `/v1/stores/${shopId}/orders/${orderId}/refund`, {
        ...merchant(),
        payload: { action: 'reject' },
      });
      expect(rejected.statusCode, rejected.body).toBe(200);
      expect(rejected.json()).toMatchObject({ refundStatus: 'refund_rejected' });
    });

    it('refuses confirm from none (skipping request) with 409', async () => {
      const { orderId } = await checkoutAndSettle();

      const response = await call('POST', `/v1/stores/${shopId}/orders/${orderId}/refund`, {
        ...merchant(),
        payload: { action: 'confirm' },
      });
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().error.code).toBe('INVALID_STATE_TRANSITION');
    });

    // -------------------------------------------------------------------------
    // Downloads (docs/M4_DESIGN.md §5): direct token minting against a real entitlement + asset.
    // -------------------------------------------------------------------------

    async function mintTokenForFreshOrder(
      mintOverrides: { expiresAt?: Date; maxUses?: number } = {},
    ): Promise<{ orderId: string; rawToken: string }> {
      const { orderId } = await checkoutAndSettle();
      const entitlements = await entitlementsForOrder(orderId);
      const entitlement = entitlements[0];
      if (!entitlement) throw new Error('mintTokenForFreshOrder: no entitlement minted');
      const { rawToken } = await withServiceScope(handle, (scope) =>
        downloadTokensRepository.mint(scope, shopId, {
          entitlementId: entitlement.id,
          ...mintOverrides,
        }),
      );
      return { orderId, rawToken };
    }

    it('streams the real stored bytes back with the right headers', async () => {
      const { rawToken } = await mintTokenForFreshOrder();

      const response = await call('GET', `/v1/public/downloads/${rawToken}`);
      expect(response.statusCode, response.body.slice(0, 200)).toBe(200);
      expect(response.headers['content-type']).toContain('application/pdf');
      expect(response.headers['content-disposition']).toContain('widget.pdf');
      expect(Buffer.compare(response.rawPayload, assetBytes)).toBe(0);
    });

    it('answers the same 404 for an unknown token', async () => {
      const response = await call('GET', `/v1/public/downloads/${randomBytes(32).toString('hex')}`);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({
        error: { code: 'NOT_FOUND', message: 'download link not found' },
      });
    });

    it('a single-use token works once, then answers 404', async () => {
      const { rawToken } = await mintTokenForFreshOrder({ maxUses: 1 });

      const first = await call('GET', `/v1/public/downloads/${rawToken}`);
      expect(first.statusCode, first.body.slice(0, 200)).toBe(200);

      const second = await call('GET', `/v1/public/downloads/${rawToken}`);
      expect(second.statusCode).toBe(404);
      expect(second.json()).toMatchObject({
        error: { code: 'NOT_FOUND', message: 'download link not found' },
      });
    });

    it('an already-expired token answers 404', async () => {
      const { rawToken } = await mintTokenForFreshOrder({
        expiresAt: new Date(Date.now() - 60_000),
      });

      const response = await call('GET', `/v1/public/downloads/${rawToken}`);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({
        error: { code: 'NOT_FOUND', message: 'download link not found' },
      });
    });

    it('a token whose entitlement was revoked by a refund answers 404', async () => {
      const { orderId, rawToken } = await mintTokenForFreshOrder();

      const requested = await call('POST', `/v1/stores/${shopId}/orders/${orderId}/refund`, {
        ...merchant(),
        payload: { action: 'request' },
      });
      expect(requested.statusCode, requested.body).toBe(200);
      const confirmed = await call('POST', `/v1/stores/${shopId}/orders/${orderId}/refund`, {
        ...merchant(),
        payload: { action: 'confirm' },
      });
      expect(confirmed.statusCode, confirmed.body).toBe(200);

      // The token itself is still unexpired and unexhausted - only the owning entitlement changed.
      const response = await call('GET', `/v1/public/downloads/${rawToken}`);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({
        error: { code: 'NOT_FOUND', message: 'download link not found' },
      });
    });
  },
);
