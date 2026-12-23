/**
 * Integration tests for the M3 payment reconciliation sweep (plan section 6, step 8) against a
 * real PostgreSQL, using the same harness shape as `apps/api/src/checkout.integration.test.ts`.
 *
 * `@veilcommerce/api/server` is imported here ONLY to create a merchant + store through its real
 * HTTP routes - `apps/web`'s Vercel bridge already imports the same package the same way
 * (ADR-0010), so this is not a new kind of cross-app edge. Orders and payment attempts are then
 * written directly through the repositories, not through `POST .../checkout`, because these tests
 * need `expiresAt` values and provider/status combinations no HTTP route would ever produce
 * (an already-expired order, a provider with no payment account at all).
 *
 * Proves:
 *   - an order past its own `expiresAt`, still `pending_payment`, moves to `expired` together with
 *     any payment attempt under it still `created`/`pending`;
 *   - a payment attempt discovered by POLLING (never a webhook) settles through the exact same
 *     `decideSettlement` decision `routes/v1/webhooks.ts` applies, including the "cannot fulfil"
 *     half of the M3 acceptance gate: a polled amount that does not exactly match `expected` lands
 *     in `exception`, never `settled`;
 *   - a provider `resolveAdapter` has no adapter for is skipped (not an error) and left untouched.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { type ApiEnv, loadApiEnv } from '@veilcommerce/config';
import {
  createDb,
  type DbHandle,
  type OrderRow,
  ordersRepository,
  type PaymentAttemptRow,
  paymentAttemptsRepository,
  runMigrations,
  withServiceScope,
} from '@veilcommerce/db';
import { formatStoredAssetAmount } from '@veilcommerce/commerce';
import type { InvoiceStatus, PaymentAdapter } from '@veilcommerce/payments';
import { buildServer, type ApiServer } from '@veilcommerce/api/server';
import { config as loadDotenv, parse as parseDotenv } from 'dotenv';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type ReconciliationAdapter, runPaymentReconciliationSweep } from './payment-sweep.js';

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
    '[apps/worker payment-sweep.integration.test] DATABASE_URL points at a hosted Postgres; integration tests only run against the local Docker service.',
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
        ' @veilcommerce/worker payment-sweep integration tests SKIPPED: Postgres is not reachable.\n' +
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
    '[apps/worker payment-sweep.integration.test] CI is set but Postgres is not reachable; this suite must run in CI.',
  );
}

/** `apps/api/src/plugins/session.ts`'s `SESSION_COOKIE`; not re-exported from `@veilcommerce/api/server`. */
const SESSION_COOKIE = 'vc_session';

const ORIGIN = 'http://localhost:3000';
const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_worker_reconcile_test_${suffix}`;
const PASSWORD = 'correct horse battery staple';

/** Builds an `InvoiceStatus`-returning stub; the sweep only ever reads `.state` / `.received`. */
function statusAdapter(
  state: InvoiceStatus['state'],
  received?: InvoiceStatus['received'],
): PaymentAdapter {
  const status: InvoiceStatus = {
    provider: 'fake',
    accountRef: 'acct',
    providerInvoiceId: 'inv',
    state,
    expected: {
      asset: 'USDC',
      network: 'fake-simulation',
      amountBaseUnits: 25_000_000n,
      decimals: 6,
    },
    received,
    final: state === 'settled' || state === 'failed' || state === 'expired',
    expiresAt: new Date(Date.now() + 60_000),
    fetchedAt: new Date(),
  };
  return {
    provider: 'fake',
    isSimulation: true,
    createInvoice: () => {
      throw new Error('statusAdapter: createInvoice is not used by the reconciliation sweep');
    },
    verifyWebhook: () => {
      throw new Error('statusAdapter: verifyWebhook is not used by the reconciliation sweep');
    },
    getInvoice: async () => status,
  };
}

describe.skipIf(!available)('M3 payment reconciliation sweep against real Postgres', () => {
  let admin: ReturnType<typeof postgres>;
  let handle: DbHandle;
  let testDbUrl: string;
  let app: ApiServer;
  let token: string;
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
        orgName: 'Reconcile Org',
      },
    });
    expect(registered.statusCode, registered.body).toBe(201);
    token = registered.cookies.find((cookie) => cookie.name === SESSION_COOKIE)?.value ?? '';
    expect(token.length).toBeGreaterThan(0);

    const createdStore = await app.inject({
      method: 'POST',
      url: '/v1/stores',
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: token },
      payload: {
        name: `reconcile-shop-${suffix}`,
        slug: `reconcile-shop-${suffix}`,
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

  let orderCounter = 0;

  /** An order + one payment attempt under it, written directly (no HTTP route allows these shapes). */
  async function seedOrderWithAttempt(input: {
    orderExpiresAt: Date;
    attemptExpiresAt: Date;
    provider: string;
    attemptStatus?: 'created' | 'pending';
  }): Promise<{ order: OrderRow; attempt: PaymentAttemptRow }> {
    orderCounter += 1;
    const key = `reconcile-${suffix}-${orderCounter}`;
    return withServiceScope(handle, async (scope) => {
      const order = await ordersRepository.create(scope, storeId, {
        customerEmailEncrypted: 'ciphertext-not-checked-by-this-test',
        customerEmailHash: 'hash-not-checked-by-this-test',
        totalMinor: 2500n,
        currency: 'USD',
        idempotencyKey: key,
        expiresAt: input.orderExpiresAt,
        items: [],
      });
      let attempt = await paymentAttemptsRepository.create(scope, storeId, {
        orderId: order.id,
        paymentAccountId: null,
        provider: input.provider,
        providerInvoiceId: `inv-${key}`,
        expectedAmount: formatStoredAssetAmount({
          asset: 'USDC',
          network: 'fake-simulation',
          amountBaseUnits: 25_000_000n,
          decimals: 6,
        }),
        asset: 'USDC',
        network: 'fake-simulation',
        idempotencyKey: key,
        expiresAt: input.attemptExpiresAt,
      });
      if (input.attemptStatus === 'pending') {
        attempt =
          (await paymentAttemptsRepository.transition(scope, storeId, attempt.id, 'pending')) ??
          attempt;
      }
      return { order, attempt };
    });
  }

  async function reloadOrder(orderId: string): Promise<OrderRow | null> {
    return withServiceScope(handle, (scope) => ordersRepository.getPublic(scope, storeId, orderId));
  }

  async function reloadAttempt(attemptId: string): Promise<PaymentAttemptRow | null> {
    return withServiceScope(handle, (scope) =>
      paymentAttemptsRepository.getById(scope, storeId, attemptId),
    );
  }

  it('expires an abandoned order and its still-open payment attempt', async () => {
    const past = new Date(Date.now() - 60_000);
    const { order, attempt } = await seedOrderWithAttempt({
      orderExpiresAt: past,
      attemptExpiresAt: past,
      provider: 'fake',
    });

    const summary = await runPaymentReconciliationSweep({
      db: handle,
      resolveAdapter: () => null,
      now: () => new Date(),
    });
    expect(summary.expiredOrders).toBeGreaterThanOrEqual(1);
    expect(summary.expiredAttempts).toBeGreaterThanOrEqual(1);

    const reloadedOrder = await reloadOrder(order.id);
    const reloadedAttempt = await reloadAttempt(attempt.id);
    expect(reloadedOrder?.status).toBe('expired');
    expect(reloadedAttempt?.status).toBe('expired');
  });

  it('settles a payment attempt discovered purely by polling, never by a webhook', async () => {
    const future = new Date(Date.now() + 60 * 60_000);
    const { order, attempt } = await seedOrderWithAttempt({
      orderExpiresAt: future,
      attemptExpiresAt: future,
      provider: 'request-network',
    });

    const target: ReconciliationAdapter = {
      adapter: statusAdapter('settled', {
        asset: 'USDC',
        network: 'fake-simulation',
        amountBaseUnits: 25_000_000n,
        decimals: 6,
      }),
      accountRef: 'acct-1',
    };
    const summary = await runPaymentReconciliationSweep({
      db: handle,
      resolveAdapter: (candidate) => (candidate.id === attempt.id ? target : null),
    });
    expect(summary.polled).toBe(1);
    expect(summary.settled).toBe(1);

    const reloadedOrder = await reloadOrder(order.id);
    const reloadedAttempt = await reloadAttempt(attempt.id);
    expect(reloadedOrder?.status).toBe('paid');
    expect(reloadedAttempt?.status).toBe('settled');
  });

  it('a polled amount that does not match expected lands in exception, never settled', async () => {
    const future = new Date(Date.now() + 60 * 60_000);
    const { order, attempt } = await seedOrderWithAttempt({
      orderExpiresAt: future,
      attemptExpiresAt: future,
      provider: 'onchain-watcher',
    });

    const target: ReconciliationAdapter = {
      adapter: statusAdapter('settled', {
        asset: 'USDC',
        network: 'fake-simulation',
        amountBaseUnits: 1_000_000n, // underpaid: expected 25_000_000n
        decimals: 6,
      }),
      accountRef: 'acct-2',
    };
    const summary = await runPaymentReconciliationSweep({
      db: handle,
      resolveAdapter: (candidate) => (candidate.id === attempt.id ? target : null),
    });
    expect(summary.polled).toBe(1);
    expect(summary.exceptioned).toBe(1);
    expect(summary.settled).toBe(0);

    const reloadedOrder = await reloadOrder(order.id);
    const reloadedAttempt = await reloadAttempt(attempt.id);
    expect(reloadedOrder?.status).toBe('payment_exception');
    expect(reloadedAttempt?.status).toBe('exception');
  });

  it('skips a provider with no worker-side adapter wired yet, leaving it untouched', async () => {
    const future = new Date(Date.now() + 60 * 60_000);
    const { attempt } = await seedOrderWithAttempt({
      orderExpiresAt: future,
      attemptExpiresAt: future,
      provider: 'hushh',
    });

    const summary = await runPaymentReconciliationSweep({
      db: handle,
      resolveAdapter: () => null,
    });
    expect(summary.skippedNoAdapter).toBeGreaterThanOrEqual(1);

    const reloadedAttempt = await reloadAttempt(attempt.id);
    expect(reloadedAttempt?.status).toBe('created');
  });
});
