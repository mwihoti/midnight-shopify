/**
 * Integration tests for the M4 delivery queue processors (docs/M4_DESIGN.md §4) against a real
 * PostgreSQL, using the same harness shape as `../reconcile/payment-sweep.integration.test.ts`.
 *
 * `@veilcommerce/api/server` is imported here ONLY to create a merchant + store through its real
 * HTTP routes, exactly like the reconciliation suite does. The product, its verified asset, the
 * order and its paid-order side effects (entitlements + outbox rows, via
 * `fulfillmentRepository.fulfillOrder` - the SAME function webhook ingress and the merchant
 * exception route call) are then seeded directly through repositories, because the worker's own
 * processors never go through HTTP and the shapes needed here (a `paid` order with real
 * entitlements, a buyer e-mail the processor must be able to decrypt) are cheaper to build directly
 * than to drive through a full checkout + webhook round trip.
 *
 * `createFakeEmailAdapter` (`@veilcommerce/email`) stands in for a real mail provider exactly like
 * the `fake` payment adapter stands in for a real payment provider elsewhere in this repo (docs/
 * M4_DESIGN.md §7, §1): it is the only adapter this environment can exercise end to end.
 *
 * Proves:
 *   - `processSendOrderEmail` sends exactly one receipt e-mail to the order's buyer address;
 *   - `processDeliverOrder` mints one fresh download token per ACTIVE entitlement, sends one
 *     magic-link e-mail listing all of them, and transitions the order to `fulfilled`;
 *   - a second call for the same already-`fulfilled` order is a safe no-op on the order's state,
 *     but mints a NEW, DIFFERENT token each time (tokens are never reused, §4);
 *   - a revoked entitlement is skipped entirely - no link, and if it was the only one, no e-mail -
 *     while the order still reaches `fulfilled`.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { buildServer, type ApiServer } from '@veilcommerce/api/server';
import { type ApiEnv, loadApiEnv } from '@veilcommerce/config';
import {
  createDb,
  type DbHandle,
  entitlementsRepository,
  fulfillmentRepository,
  ordersRepository,
  productAssetsRepository,
  productsRepository,
  runMigrations,
  withServiceScope,
  withStoreScope,
} from '@veilcommerce/db';
import { createFakeEmailAdapter, type EmailMessage } from '@veilcommerce/email';
import { hmacHex, sealSecret } from '@veilcommerce/shared';
import { config as loadDotenv, parse as parseDotenv } from 'dotenv';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type DeliveryJobDeps, processDeliverOrder, processSendOrderEmail } from './delivery.js';

loadDotenv({ path: resolve(import.meta.dirname, '../../../../.env'), quiet: true });

function testEnv(overrides: Record<string, string> = {}): ApiEnv {
  const examplePath = resolve(import.meta.dirname, '../../../../.env.example');
  const parsed = parseDotenv(readFileSync(examplePath, 'utf8'));
  return loadApiEnv({ ...parsed, NODE_ENV: 'test', LOG_LEVEL: 'silent', ...overrides });
}

const DEFAULT_LOCAL_DATABASE_URL =
  'postgres://veilcommerce:veilcommerce@localhost:5432/veilcommerce';

const adminUrl =
  process.env.DATABASE_URL && process.env.DATABASE_URL.length > 0
    ? process.env.DATABASE_URL
    : DEFAULT_LOCAL_DATABASE_URL;

if (/neon\.tech|vercel|supabase\.co/i.test(adminUrl)) {
  throw new Error(
    '[apps/worker delivery.integration.test] DATABASE_URL points at a hosted Postgres; integration tests only run against the local Docker service.',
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
        ' @veilcommerce/worker delivery integration tests SKIPPED: Postgres is not reachable.\n' +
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
    '[apps/worker delivery.integration.test] CI is set but Postgres is not reachable; this suite must run in CI.',
  );
}

/** `apps/api/src/plugins/session.ts`'s `SESSION_COOKIE`; not re-exported from `@veilcommerce/api/server`. */
const SESSION_COOKIE = 'vc_session';

const ORIGIN = 'http://localhost:3000';
const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_worker_delivery_test_${suffix}`;
const PASSWORD = 'correct horse battery staple';

/**
 * Matches `.env.example`'s `SECRET_ENCRYPTION_KEY` (64 zero hex chars, a valid 32-byte key) -
 * fixed here rather than read off `app.env` so the deps object below does not have to depend on
 * the HTTP-only `app` at all.
 */
const SECRET_ENCRYPTION_KEY = '0'.repeat(64);

/** The last `/downloads/:token` segment out of a magic-link e-mail's plain-text body. */
function tokensIn(text: string): string[] {
  return [...text.matchAll(/\/downloads\/([0-9a-f]+)/g)].map((match) => match[1] ?? '');
}

describe.skipIf(!available)('M4 delivery queue processors against real Postgres', () => {
  let admin: ReturnType<typeof postgres>;
  let handle: DbHandle;
  let testDbUrl: string;
  let app: ApiServer;
  let token: string;
  let userId: string;
  let storeId: string;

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

    const registered = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      headers: { origin: ORIGIN },
      payload: {
        email: `merchant-${suffix}@example.com`,
        password: PASSWORD,
        orgName: 'Delivery Org',
      },
    });
    expect(registered.statusCode, registered.body).toBe(201);
    token = registered.cookies.find((cookie) => cookie.name === SESSION_COOKIE)?.value ?? '';
    expect(token.length).toBeGreaterThan(0);
    userId = (registered.json() as { user: { id: string } }).user.id;

    const createdStore = await app.inject({
      method: 'POST',
      url: '/v1/stores',
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: token },
      payload: {
        name: `delivery-shop-${suffix}`,
        slug: `delivery-shop-${suffix}`,
        currency: 'USD',
      },
    });
    expect(createdStore.statusCode, createdStore.body).toBe(201);
    storeId = createdStore.json().id as string;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await handle?.close();
    if (admin) {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
      await admin.end({ timeout: 2 });
    }
  }, 60_000);

  let productCounter = 0;

  /**
   * Seeds a `paid` order with one product line (verified asset attached) and runs it through
   * `fulfillmentRepository.fulfillOrder` - the exact function webhook ingress, the reconciliation
   * sweep and the exception-resolution route all call. Returns its real, decryptable buyer e-mail
   * and the entitlement ids `fulfillOrder` created.
   */
  async function seedPaidOrder(quantity: number): Promise<{
    orderId: string;
    buyerEmail: string;
    entitlementIds: string[];
  }> {
    productCounter += 1;
    const label = `delivery-${suffix}-${productCounter}`;
    const buyerEmail = `buyer-${label}@example.com`;

    const productId = await withStoreScope(handle, storeId, async (scope) => {
      const product = await productsRepository.create(
        scope,
        { slug: label, title: `Delivery product ${productCounter}`, priceMinor: 1_000n },
        { userId },
      );
      const version = await productAssetsRepository.nextVersion(scope, product.id);
      const pending = await productAssetsRepository.createPending(scope, {
        productId: product.id,
        objectKey: `stores/${storeId}/products/${product.id}/assets/${randomBytes(8).toString('hex')}/v${version ?? 1}/file.pdf`,
        version: version ?? 1,
        fileName: `${label}.pdf`,
        contentType: 'application/pdf',
        intentExpiresAt: new Date(Date.now() + 600_000),
      });
      expect(pending).not.toBeNull();
      await productAssetsRepository.markVerified(scope, pending?.id ?? '', {
        contentHash: 'e'.repeat(64),
        sizeBytes: 256n,
      });
      return product.id;
    });

    const orderId = await withServiceScope(handle, async (scope) => {
      const created = await ordersRepository.create(scope, storeId, {
        customerEmailEncrypted: sealSecret(buyerEmail, SECRET_ENCRYPTION_KEY),
        customerEmailHash: hmacHex(buyerEmail.toLowerCase(), SECRET_ENCRYPTION_KEY),
        totalMinor: 1_000n * BigInt(quantity),
        currency: 'USD',
        idempotencyKey: label,
        expiresAt: new Date(Date.now() + 60 * 60_000),
        items: [
          {
            productId,
            assetVersion: 1,
            quantity,
            titleSnapshot: `Delivery product ${productCounter}`,
            unitPriceMinorSnapshot: 1_000n,
            currencySnapshot: 'USD',
          },
        ],
      });
      await ordersRepository.transition(scope, created.id, 'paid', {}, storeId);
      await fulfillmentRepository.fulfillOrder(scope, storeId, created.id);
      return created.id;
    });

    const entitlementIds = await withServiceScope(handle, async (scope) => {
      const items = await ordersRepository.getItemsForOrder(scope, orderId, storeId);
      const rows = await entitlementsRepository.listByOrderItemIds(
        scope,
        storeId,
        items.map((item) => item.id),
      );
      return rows.map((row) => row.id);
    });
    expect(entitlementIds).toHaveLength(quantity);

    return { orderId, buyerEmail, entitlementIds };
  }

  function depsWith(email: ReturnType<typeof createFakeEmailAdapter>): DeliveryJobDeps {
    return {
      db: handle,
      email,
      secretEncryptionKey: SECRET_ENCRYPTION_KEY,
      appBaseUrl: ORIGIN,
    };
  }

  // -------------------------------------------------------------------------
  // processSendOrderEmail
  // -------------------------------------------------------------------------

  it('sends exactly one receipt e-mail to the buyer address', async () => {
    const { orderId, buyerEmail } = await seedPaidOrder(1);
    const email = createFakeEmailAdapter();

    await processSendOrderEmail(depsWith(email), {
      type: 'send_order_email',
      storeId,
      orderId,
      template: 'receipt',
    });

    expect(email.sent).toHaveLength(1);
    const message = email.sent[0] as EmailMessage;
    expect(message.to).toBe(buyerEmail);
    expect(message.subject).toBe(`Order confirmation - ${orderId}`);
    expect(message.text).toContain('Thank you for your order');
    expect(message.text).toContain(orderId);
  });

  // -------------------------------------------------------------------------
  // processDeliverOrder: happy path, retries, revocation.
  // -------------------------------------------------------------------------

  it('mints one token per active entitlement, sends one magic-link e-mail, and fulfils the order', async () => {
    const { orderId, buyerEmail, entitlementIds } = await seedPaidOrder(2);
    const email = createFakeEmailAdapter();

    await processDeliverOrder(depsWith(email), {
      type: 'deliver_order',
      storeId,
      orderId,
      entitlementIds,
    });

    expect(email.sent).toHaveLength(1);
    const message = email.sent[0] as EmailMessage;
    expect(message.to).toBe(buyerEmail);
    expect(message.subject).toBe(`Your download links - order ${orderId}`);
    const tokens = tokensIn(message.text);
    expect(tokens).toHaveLength(2);
    expect(new Set(tokens).size).toBe(2);

    const order = await withServiceScope(handle, (scope) =>
      ordersRepository.getPublic(scope, storeId, orderId),
    );
    expect(order?.status).toBe('fulfilled');
  });

  it('a retried delivery is a safe no-op on order state, but mints a fresh, different token', async () => {
    const { orderId, entitlementIds } = await seedPaidOrder(1);
    const job = { type: 'deliver_order' as const, storeId, orderId, entitlementIds };

    const firstEmail = createFakeEmailAdapter();
    await processDeliverOrder(depsWith(firstEmail), job);
    const firstTokens = tokensIn((firstEmail.sent[0] as EmailMessage).text);
    expect(firstTokens).toHaveLength(1);

    const secondEmail = createFakeEmailAdapter();
    await processDeliverOrder(depsWith(secondEmail), job);
    const secondTokens = tokensIn((secondEmail.sent[0] as EmailMessage).text);
    expect(secondTokens).toHaveLength(1);

    expect(secondTokens[0]).not.toBe(firstTokens[0]);

    const order = await withServiceScope(handle, (scope) =>
      ordersRepository.getPublic(scope, storeId, orderId),
    );
    expect(order?.status).toBe('fulfilled');
  });

  it('skips a revoked entitlement entirely; if it was the only one, no e-mail is sent, but the order still fulfils', async () => {
    const { orderId, entitlementIds } = await seedPaidOrder(1);
    const items = await withServiceScope(handle, (scope) =>
      ordersRepository.getItemsForOrder(scope, orderId, storeId),
    );
    await withServiceScope(handle, (scope) =>
      entitlementsRepository.revokeForOrderItems(
        scope,
        storeId,
        items.map((item) => item.id),
        'test revocation',
      ),
    );

    const email = createFakeEmailAdapter();
    await processDeliverOrder(depsWith(email), {
      type: 'deliver_order',
      storeId,
      orderId,
      entitlementIds,
    });

    expect(email.sent).toHaveLength(0);

    const order = await withServiceScope(handle, (scope) =>
      ordersRepository.getPublic(scope, storeId, orderId),
    );
    expect(order?.status).toBe('fulfilled');
  });
});
