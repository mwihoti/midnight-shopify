/**
 * Integration tests against a real Postgres (infra/docker-compose.yml, service `postgres`).
 *
 * A throw-away database is created for the run, migrated from scratch, seeded twice, probed for
 * constraints and RLS, then dropped. DATABASE_URL comes from the shell, then the repo-root `.env`
 * (`loadDatabaseUrl`). Skips loudly when Postgres is unreachable on a developer machine and FAILS
 * when CI=true: CI provides the service, so a skip there is a configuration bug.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { isAppError } from '@veilcommerce/shared';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  APP_ROLE,
  assertRestrictedLogin,
  createDb,
  type DbHandle,
  SERVICE_ROLE,
  type Tx,
  UNRESTRICTED_LOGIN_MESSAGE,
  withPublicScope,
  withPublicStoreScope,
  withServiceScope,
  withStoreScope,
  withUserScope,
} from './client.js';
import { loadDatabaseUrl } from './env.js';
import { RLS_TABLES, TABLE_NAMES, TENANT_TABLES } from './index.js';
import { runMigrations } from './migrator.js';
import { loginUrl, provisionLoginRoles } from './provisioning.js';
import { accountsRepository } from './repositories/accounts.js';
import { auditEventsRepository } from './repositories/audit-events.js';
import { organizationsRepository } from './repositories/organizations.js';
import { productAssetsRepository } from './repositories/product-assets.js';
import {
  ALLOWED_PRODUCT_TRANSITIONS,
  canChangeProductSlug,
  productsRepository,
} from './repositories/products.js';
import { publicCatalogRepository } from './repositories/public-catalog.js';
import { sessionsRepository } from './repositories/sessions.js';
import {
  ALLOWED_STORE_TRANSITIONS,
  canChangeSlug,
  storesRepository,
} from './repositories/stores.js';
import * as schema from './schema/index.js';
import { runSeed, SEED, SEED_UUIDS } from './seeding.js';

const adminUrl = loadDatabaseUrl({ allowDefault: true });

/**
 * Safety net (M2): this suite CREATEs and DROPs databases WITH (FORCE) on whatever `DATABASE_URL`
 * resolves to, and until M2 it had no guard at all - unlike apps/api/src/v1.integration.test.ts,
 * whose hosted-URL check this mirrors and then tightens to "loopback or nothing".
 * `DATABASE_URL_NEON`, `DATABASE_URL_NEON_DIRECT` and `DATABASE_URL_NEON_API` point at the hosted
 * Neon database and must never be copied into `DATABASE_URL` for a test run.
 */
function assertLocalDatabaseUrl(url: string): void {
  const where = '[@veilcommerce/db db.integration.test]';
  if (/neon\.tech|vercel|supabase\.co/i.test(url)) {
    throw new Error(
      `${where} DATABASE_URL points at a hosted Postgres; this suite CREATEs and DROPs databases and only ever runs against the local Docker service (infra/docker-compose.yml). Never copy DATABASE_URL_NEON* into DATABASE_URL.`,
    );
  }
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    throw new Error(`${where} DATABASE_URL is not a parseable URL.`);
  }
  // Strip the brackets postgres://[::1]:5432/... keeps in some forms.
  const bare = host.replace(/^\[|\]$/g, '');
  const loopback = bare === 'localhost' || bare === '::1' || /^127\.\d+\.\d+\.\d+$/.test(bare);
  if (!loopback) {
    throw new Error(
      `${where} DATABASE_URL host ${JSON.stringify(bare)} is not loopback; this suite CREATEs and DROPs databases and only ever runs against the local Docker service (infra/docker-compose.yml). Start it with: docker compose -f infra/docker-compose.yml up -d postgres`,
    );
  }
}

assertLocalDatabaseUrl(adminUrl);

const testDbName = `veilcommerce_test_${randomBytes(4).toString('hex')}`;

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
        ' @veilcommerce/db integration tests SKIPPED: Postgres is not reachable.\n' +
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
const required =
  process.env['CI'] !== undefined && !['', '0', 'false'].includes(process.env['CI'].toLowerCase());
if (!available && required) {
  throw new Error(
    '[@veilcommerce/db] CI=true but Postgres is not reachable; the integration suite must run in CI.',
  );
}

/** postgres.js error code, unwrapping drizzle's DrizzleQueryError if present. */
function pgCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (error as { cause?: unknown }).cause;
  return pgCode(cause);
}

const ROLLBACK = Symbol('rollback');

/** Run `fn` under the service role and always roll back, so tests leave no residue. */
async function withRollback(handle: DbHandle, fn: (tx: Tx) => Promise<void>): Promise<void> {
  await withServiceScope(handle, async ({ tx }) => {
    await fn(tx);
    throw ROLLBACK;
  }).catch((error: unknown) => {
    if (error !== ROLLBACK) throw error;
  });
}

const A = SEED_UUIDS.storePublished;
const B = SEED_UUIDS.storeDraft;
const SHA256_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const FAR_FUTURE = new Date('2099-01-01T00:00:00Z');

/** `AppError` with the given code (and, optionally, matching `details`). */
function appError(code: string, details?: Record<string, unknown>) {
  return (e: unknown) =>
    isAppError(e) &&
    e.code === code &&
    (details === undefined || Object.entries(details).every(([k, v]) => e.details?.[k] === v));
}

const tokenHashOf = (token: string) => createHash('sha256').update(token).digest('hex');

describe.skipIf(!available)('@veilcommerce/db against real Postgres', () => {
  let admin: ReturnType<typeof postgres>;
  let handle: DbHandle;
  let testDbUrl: string;
  // Throw-away LOGIN roles created by the provisioning test (roles are cluster-wide, so they get
  // unique names and are dropped in afterAll).
  const suffix = testDbName.slice(-8);
  const apiLoginRole = `vc_test_api_${suffix}`;
  const workerLoginRole = `vc_test_worker_${suffix}`;
  // INHERIT login granted the migrating (table-owning) role: owns the tables for RLS purposes.
  const inheritLoginRole = `vc_test_inherit_${suffix}`;
  const loginHandles: DbHandle[] = [];

  beforeAll(async () => {
    admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`CREATE DATABASE "${testDbName}"`);
    const url = new URL(adminUrl);
    url.pathname = `/${testDbName}`;
    testDbUrl = url.toString();
    handle = createDb(testDbUrl, { max: 3 });
  });

  afterAll(async () => {
    for (const login of loginHandles) await login.close();
    await handle?.close();
    if (admin) {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
      await admin.unsafe(`DROP ROLE IF EXISTS "${apiLoginRole}"`);
      await admin.unsafe(`DROP ROLE IF EXISTS "${workerLoginRole}"`);
      await admin.unsafe(`DROP ROLE IF EXISTS "${inheritLoginRole}"`);
      await admin.end({ timeout: 2 });
    }
  }, 60_000);

  it('applies every migration from scratch and creates the plan s4 tables', async () => {
    const result = await runMigrations(handle);
    expect(result.applied).toBe(11);

    const rows = await handle.db.execute<{ table_name: string }>(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`,
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual([...TABLE_NAMES].sort());
  });

  it('is idempotent: re-running migrations is a no-op', async () => {
    const result = await runMigrations(handle);
    expect(result.applied).toBe(11);
  });

  // -------------------------------------------------------------------------
  // drizzle/0005: built-in accounts and sessions (ADR-0011).
  // -------------------------------------------------------------------------
  it('0005: account tables, store copy columns, policies and the two SECURITY DEFINER lookups exist', async () => {
    const columns = await handle.db.execute<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
      comment: string | null;
    }>(
      sql`SELECT c.table_name, c.column_name, c.data_type, c.is_nullable,
                 col_description(format('%I.%I', c.table_schema, c.table_name)::regclass, c.ordinal_position) AS comment
          FROM information_schema.columns c
          WHERE c.table_schema = 'public'
            AND (c.table_name, c.column_name) IN (('stores', 'description'), ('stores', 'support_email'), ('users', 'auth_user_id'), ('sessions', 'token_hash'), ('user_credentials', 'password_hash'))
          ORDER BY c.table_name, c.column_name`,
    );
    expect(columns.map((c) => [c.table_name, c.column_name, c.data_type, c.is_nullable])).toEqual([
      ['sessions', 'token_hash', 'text', 'NO'],
      ['stores', 'description', 'text', 'YES'],
      ['stores', 'support_email', 'text', 'YES'],
      ['user_credentials', 'password_hash', 'text', 'NO'],
      ['users', 'auth_user_id', 'uuid', 'NO'],
    ]);
    expect(columns.find((c) => c.column_name === 'auth_user_id')?.comment).toMatch(
      /Identity-provider subject/,
    );

    const policies = await handle.db.execute<{
      tablename: string;
      policyname: string;
      cmd: string;
    }>(
      sql`SELECT tablename, policyname, cmd FROM pg_policies WHERE tablename IN ('user_credentials', 'sessions') ORDER BY tablename`,
    );
    expect(policies).toEqual([
      { tablename: 'sessions', policyname: 'sessions_self', cmd: 'ALL' },
      { tablename: 'user_credentials', policyname: 'user_credentials_self', cmd: 'ALL' },
    ]);

    const fns = await handle.db.execute<{
      proname: string;
      prosecdef: boolean;
      provolatile: string;
      proconfig: string[] | null;
      app_exec: boolean;
      comment: string | null;
    }>(
      sql`SELECT p.proname, p.prosecdef, p.provolatile, p.proconfig,
                 has_function_privilege('veilcommerce_app', p.oid, 'EXECUTE') AS app_exec,
                 obj_description(p.oid, 'pg_proc') AS comment
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname IN ('veilcommerce_login_lookup', 'veilcommerce_session_user_id')
          ORDER BY p.proname`,
    );
    expect(fns.map((f) => [f.proname, f.prosecdef, f.provolatile, f.app_exec])).toEqual([
      ['veilcommerce_login_lookup', true, 's', true],
      ['veilcommerce_session_user_id', true, 'v', true],
    ]);
    for (const fn of fns) {
      expect(fn.proconfig).toEqual(['search_path=public, pg_temp']);
      expect(fn.comment).toMatch(/SECURITY DEFINER/);
    }
  });

  // -------------------------------------------------------------------------
  // drizzle/0004: Hushh provider (Pay with Hushh - NIGHT on Midnight testnet).
  // -------------------------------------------------------------------------
  it('0004: payment_provider has hushh; provider_data / settlement_config exist and are commented', async () => {
    const labels = await handle.db.execute<{ enumlabel: string }>(
      sql`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
          WHERE t.typname = 'payment_provider' ORDER BY e.enumsortorder`,
    );
    expect(labels.map((r) => r.enumlabel)).toEqual([...schema.PAYMENT_PROVIDER_KINDS]);

    const columns = await handle.db.execute<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
      comment: string | null;
    }>(
      sql`SELECT c.table_name, c.column_name, c.data_type, c.is_nullable,
                 col_description(format('%I.%I', c.table_schema, c.table_name)::regclass, c.ordinal_position) AS comment
          FROM information_schema.columns c
          WHERE c.table_schema = 'public'
            AND (c.table_name, c.column_name) IN (('payment_attempts', 'provider_data'), ('payment_accounts', 'settlement_config'))
          ORDER BY c.table_name`,
    );
    expect(columns.map((c) => [c.table_name, c.column_name, c.data_type, c.is_nullable])).toEqual([
      ['payment_accounts', 'settlement_config', 'jsonb', 'YES'],
      ['payment_attempts', 'provider_data', 'jsonb', 'YES'],
    ]);
    expect(columns[0]?.comment).toMatch(/NON-SECRET/);
    expect(columns[1]?.comment).toMatch(/never logged/);
  });

  it('enables RLS on every table (tenant + identity) and creates both roles', async () => {
    const rls = await handle.db.execute<{ relname: string }>(
      sql`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity ORDER BY 1`,
    );
    expect(rls.map((r) => r.relname).sort()).toEqual([...RLS_TABLES].sort());
    expect([...RLS_TABLES].sort()).toEqual([...TABLE_NAMES].sort());

    const roles = await handle.db.execute<{ rolname: string; rolbypassrls: boolean }>(
      sql`SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname IN ('veilcommerce_app', 'veilcommerce_service') ORDER BY 1`,
    );
    expect(roles).toEqual([
      { rolname: 'veilcommerce_app', rolbypassrls: false },
      { rolname: 'veilcommerce_service', rolbypassrls: true },
    ]);
  });

  it('seeds DEMO/SEED DATA idempotently (two runs, same rows)', async () => {
    const first = await runSeed(handle);
    const second = await runSeed(handle);
    expect(second).toEqual(first);
    expect(first).toEqual({ users: 1, organizations: 1, stores: 2, products: 2, productAssets: 1 });

    await withServiceScope(handle, async ({ tx }) => {
      const storeRows = await tx.select().from(schema.stores).orderBy(schema.stores.slug);
      expect(storeRows.map((s) => [s.slug, s.status])).toEqual([
        ['demo-drafts', 'draft'],
        ['demo-prints', 'published'],
      ]);
      const [pdf] = await tx
        .select()
        .from(schema.products)
        .where(sql`${schema.products.slug} = ${SEED.productSlug}`);
      expect(pdf?.priceMinor).toBe(500n);
      expect(pdf?.currency).toBe('USD');
      expect(pdf?.title).toContain('DEMO/SEED DATA');
      const [user] = await tx.select().from(schema.users);
      expect(user?.email.endsWith('@example.com')).toBe(true);
    });
  });

  // Needs the seeded store A, so it runs after the seed test above.
  it('0004: hushh attempts round-trip provider_data and are refused on any mainnet network', async () => {
    await withRollback(handle, async (tx) => {
      const [account] = await tx
        .insert(schema.paymentAccounts)
        .values({
          storeId: A,
          provider: 'hushh',
          externalAccountRef: 'demo.night',
          status: 'active',
          settlementConfig: { recipient: 'demo.night', nightPerUnit: '2.5' },
        })
        .returning();
      if (!account) throw new Error('payment account insert failed');
      expect(account.settlementConfig).toEqual({ recipient: 'demo.night', nightPerUnit: '2.5' });

      const [order] = await tx
        .insert(schema.orders)
        .values({
          storeId: A,
          customerEmailEncrypted: 'enc:placeholder',
          customerEmailHash: 'h-hushh',
          totalMinor: 500n,
          currency: 'USD',
          idempotencyKey: 'idem-hushh',
          expiresAt: FAR_FUTURE,
        })
        .returning();
      if (!order) throw new Error('order insert failed');

      const commitment = '00'.repeat(32);
      const attempt = {
        orderId: order.id,
        storeId: A,
        paymentAccountId: account.id,
        provider: 'hushh' as const,
        providerInvoiceId: `hushh1:${commitment}:12500000:4070908800`,
        expectedAmount: '12.500000',
        asset: 'NIGHT',
        network: 'midnight-undeployed',
        idempotencyKey: 'pay-hushh-1',
        expiresAt: FAR_FUTURE,
        providerData: {
          rhoHex: '11'.repeat(31),
          commitmentHex: commitment,
          vaultAddress: 'ab'.repeat(32),
        },
      };
      const [stored] = await tx.insert(schema.paymentAttempts).values(attempt).returning();
      expect(stored?.providerData).toEqual(attempt.providerData);
      // Nullable: hosted-checkout providers store nothing here.
      const [plain] = await tx
        .insert(schema.paymentAttempts)
        .values({
          ...attempt,
          provider: 'fake',
          providerInvoiceId: 'inv_fake_1',
          idempotencyKey: 'pay-fake-1',
          providerData: undefined,
          paymentAccountId: null,
        })
        .returning();
      expect(plain?.providerData).toBeNull();

      // CHECK payment_attempts_hushh_no_mainnet_check: hushh never settles on a mainnet-looking network...
      for (const network of ['midnight-mainnet', 'mainnet', 'MAINNET-2']) {
        await expect(
          tx.transaction((sp) =>
            sp.insert(schema.paymentAttempts).values({
              ...attempt,
              providerInvoiceId: `hushh1:${network}`,
              idempotencyKey: `pay-${network}`,
              network,
            }),
          ),
        ).rejects.toSatisfy((e: unknown) => pgCode(e) === '23514');
      }
      // ...while other providers keep their own network vocabulary (the CHECK is hushh-specific).
      await tx.insert(schema.paymentAttempts).values({
        ...attempt,
        provider: 'fake',
        paymentAccountId: null,
        providerInvoiceId: 'inv_fake_2',
        idempotencyKey: 'pay-fake-2',
        network: 'fake-mainnet-simulated',
      });
    });
  });

  it('enforces the unique constraints from plan s4', async () => {
    await withRollback(handle, async (tx) => {
      const expectUnique = (p: Promise<unknown>) =>
        expect(p.then(() => 'inserted')).rejects.toSatisfy((e: unknown) => pgCode(e) === '23505');

      // globally unique store slug
      await expectUnique(
        tx.transaction((sp) =>
          sp
            .insert(schema.stores)
            .values({ orgId: SEED_UUIDS.org, slug: 'demo-prints', name: 'dup' }),
        ),
      );
      // unique(org_id, user_id)
      await expectUnique(
        tx.transaction((sp) =>
          sp.insert(schema.memberships).values({ orgId: SEED_UUIDS.org, userId: SEED_UUIDS.user }),
        ),
      );
      // unique(store_id, slug) - same slug in another store is fine
      await expectUnique(
        tx.transaction((sp) =>
          sp.insert(schema.products).values({
            storeId: A,
            slug: SEED.productSlug,
            title: 'dup',
            priceMinor: 1n,
            currency: 'USD',
          }),
        ),
      );
      await tx.insert(schema.products).values({
        storeId: B,
        slug: SEED.productSlug,
        title: 'same slug, other store',
        priceMinor: 1n,
        currency: 'USD',
      });
      // unique(provider, account_ref, event_id) on webhook_events
      const wh = {
        provider: 'fake' as const,
        accountRef: 'acct_1',
        eventId: 'evt_1',
        eventType: 'invoice.settled',
        payloadDigest: SHA256_EMPTY,
      };
      await tx.insert(schema.webhookEvents).values(wh);
      await expectUnique(tx.transaction((sp) => sp.insert(schema.webhookEvents).values(wh)));
      await tx.insert(schema.webhookEvents).values({ ...wh, accountRef: 'acct_2' }); // other scope ok
      // unique provider invoice on payment_attempts
      const [order] = await tx
        .insert(schema.orders)
        .values({
          storeId: A,
          customerEmailEncrypted: 'enc:placeholder',
          customerEmailHash: 'h1',
          totalMinor: 500n,
          currency: 'USD',
          idempotencyKey: 'idem-1',
          expiresAt: FAR_FUTURE,
        })
        .returning();
      if (!order) throw new Error('order insert failed');
      const attempt = {
        orderId: order.id,
        storeId: A,
        provider: 'fake' as const,
        providerInvoiceId: 'inv_1',
        expectedAmount: '5.000000',
        asset: 'USDC',
        network: 'fake-simulated',
        idempotencyKey: 'pay-1',
        expiresAt: FAR_FUTURE,
      };
      await tx.insert(schema.paymentAttempts).values(attempt);
      await expectUnique(
        tx.transaction((sp) =>
          sp.insert(schema.paymentAttempts).values({ ...attempt, idempotencyKey: 'pay-2' }),
        ),
      );
      // outbox dedupe_key
      const job = { eventId: order.id, type: 'deliver', dedupeKey: 'deliver:order:1' };
      await tx.insert(schema.outboxJobs).values(job);
      await expectUnique(tx.transaction((sp) => sp.insert(schema.outboxJobs).values(job)));
      // download_tokens token_hash (needs the order_item -> entitlement chain)
      const [item] = await tx
        .insert(schema.orderItems)
        .values({
          orderId: order.id,
          storeId: A,
          productId: SEED_UUIDS.productPdf,
          assetVersion: 1,
          titleSnapshot: 'planner',
          unitPriceMinorSnapshot: 500n,
          currencySnapshot: 'USD',
        })
        .returning();
      if (!item) throw new Error('order item insert failed');
      const [ent] = await tx
        .insert(schema.entitlements)
        .values({ storeId: A, orderItemId: item.id, ownerBinding: 'binding-1' })
        .returning();
      if (!ent) throw new Error('entitlement insert failed');
      // duplicate settlement must not mint a second entitlement for the same unit
      await expectUnique(
        tx.transaction((sp) =>
          sp
            .insert(schema.entitlements)
            .values({ storeId: A, orderItemId: item.id, ownerBinding: 'binding-1' }),
        ),
      );
      const token = {
        storeId: A,
        entitlementId: ent.id,
        tokenHash: SHA256_EMPTY,
        expiresAt: FAR_FUTURE,
      };
      await tx.insert(schema.downloadTokens).values(token);
      await expectUnique(tx.transaction((sp) => sp.insert(schema.downloadTokens).values(token)));
    });
  });

  it('pins child rows to their parent tenant via composite FKs and CHECKs', async () => {
    await withRollback(handle, async (tx) => {
      const [order] = await tx
        .insert(schema.orders)
        .values({
          storeId: A,
          customerEmailEncrypted: 'enc:placeholder',
          customerEmailHash: 'h2',
          totalMinor: 300n,
          currency: 'USD',
          idempotencyKey: 'idem-2',
          expiresAt: FAR_FUTURE,
        })
        .returning();
      if (!order) throw new Error('order insert failed');
      // product belongs to store B, order to store A -> composite FK violation
      await expect(
        tx.transaction((sp) =>
          sp.insert(schema.orderItems).values({
            orderId: order.id,
            storeId: A,
            productId: SEED_UUIDS.productDraft,
            assetVersion: 1,
            titleSnapshot: 'x',
            unitPriceMinorSnapshot: 300n,
            currencySnapshot: 'USD',
          }),
        ),
      ).rejects.toSatisfy((e: unknown) => pgCode(e) === '23503');
      // negative price refused
      await expect(
        tx.transaction((sp) =>
          sp.insert(schema.products).values({
            storeId: A,
            slug: 'negative',
            title: 'x',
            priceMinor: -1n,
            currency: 'USD',
          }),
        ),
      ).rejects.toSatisfy((e: unknown) => pgCode(e) === '23514');
      // mainnet credential refused at the database too
      await expect(
        tx.transaction((sp) =>
          sp.insert(schema.privacyCredentials).values({
            storeId: A,
            entitlementId: '00000000-0000-4000-8000-000000000000',
            networkId: 'mainnet',
          }),
        ),
      ).rejects.toSatisfy((e: unknown) => {
        const code = pgCode(e);
        return code === '23514' || code === '23503';
      });
    });
  });

  it('RLS: the app role only sees and writes the scoped store', async () => {
    const seenFromA = await withStoreScope(handle, A, async (scope) => ({
      store: await storesRepository.get(scope),
      products: await productsRepository.list(scope),
      allStores: await scope.tx.select().from(schema.stores),
      allProducts: await scope.tx.select().from(schema.products),
    }));
    expect(seenFromA.store?.slug).toBe('demo-prints');
    expect(seenFromA.products.items.map((p) => p.slug)).toEqual([SEED.productSlug]);
    expect(seenFromA.allStores.map((s) => s.id)).toEqual([A]);
    expect(seenFromA.allProducts.every((p) => p.storeId === A)).toBe(true);

    const seenFromB = await withStoreScope(handle, B, async (scope) => ({
      store: await storesRepository.get(scope),
      byForeignSlug: await productsRepository.getBySlug(scope, SEED.productSlug),
      allProducts: await scope.tx.select().from(schema.products),
    }));
    expect(seenFromB.store?.slug).toBe('demo-drafts');
    expect(seenFromB.byForeignSlug).toBeNull();
    expect(seenFromB.allProducts.map((p) => p.storeId)).toEqual([B]);

    // Writing a row for store A while scoped to B is refused by the policy's WITH CHECK.
    await expect(
      withStoreScope(handle, B, (scope) =>
        scope.tx.insert(schema.products).values({
          storeId: A,
          slug: 'smuggled',
          title: 'cross-tenant write',
          priceMinor: 1n,
          currency: 'USD',
        }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '42501');

    // Updating another tenant's row through the scoped tx silently affects zero rows.
    const updated = await withStoreScope(handle, B, (scope) =>
      scope.tx
        .update(schema.stores)
        .set({ name: 'hijacked' })
        .where(sql`${schema.stores.id} = ${A}`)
        .returning(),
    );
    expect(updated).toEqual([]);

    // No scope set at all -> the app role sees nothing.
    const unscoped = await handle.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE ${sql.identifier(APP_ROLE)}`);
      return tx.select().from(schema.products);
    });
    expect(unscoped).toEqual([]);
  });

  it('RLS: the service role bypasses tenant isolation (documented, audited path)', async () => {
    const seen = await withServiceScope(handle, async ({ tx, bypassesRls }) => ({
      bypassesRls,
      stores: await tx.select().from(schema.stores),
      products: await tx.select().from(schema.products),
    }));
    expect(seen.bypassesRls).toBe(true);
    expect(seen.stores.map((s) => s.id).sort()).toEqual([A, B].sort());
    expect(new Set(seen.products.map((p) => p.storeId))).toEqual(new Set([A, B]));
  });

  it('withStoreScope / withUserScope refuse non-UUID ids', async () => {
    await expect(withStoreScope(handle, 'demo-prints', async () => 1)).rejects.toThrow(/UUID/);
    await expect(withStoreScope(handle, '', async () => 1)).rejects.toThrow(/UUID/);
    await expect(withUserScope(handle, 'demo-merchant', async () => 1)).rejects.toThrow(/UUID/);
  });

  // -------------------------------------------------------------------------
  // drizzle/0002: identity tables under RLS, public published-store read, org-member store access.
  // A second merchant (user2 / org2 / one draft store) is created under the service role so the
  // isolation assertions have something to be isolated from.
  // -------------------------------------------------------------------------
  const USER2 = 'de000000-0000-4000-8000-0000000000f1';
  const ORG2 = 'de000000-0000-4000-8000-0000000000f2';
  const STORE2 = 'de000000-0000-4000-8000-0000000000f3';

  it('public scope (no tenant, no user) sees only published stores and no identity rows', async () => {
    await withServiceScope(handle, async ({ tx }) => {
      await tx
        .insert(schema.users)
        .values({
          id: USER2,
          authUserId: 'de000000-0000-4000-8000-0000000000a2',
          email: 'other@example.com',
        })
        .onConflictDoNothing();
      await tx
        .insert(schema.organizations)
        .values({ id: ORG2, name: 'Other Merchant', ownerId: USER2 })
        .onConflictDoNothing();
      await tx
        .insert(schema.memberships)
        .values({ orgId: ORG2, userId: USER2, role: 'owner' })
        .onConflictDoNothing();
      await tx
        .insert(schema.stores)
        .values({ id: STORE2, orgId: ORG2, slug: 'other-drafts', name: 'Other (draft)' })
        .onConflictDoNothing();
    });

    const seen = await withPublicScope(handle, async (scope) => ({
      published: await storesRepository.findPublishedBySlug(scope, SEED.storePublishedSlug),
      draft: await storesRepository.findPublishedBySlug(scope, SEED.storeDraftSlug),
      allStores: await scope.tx.select().from(schema.stores),
      users: await scope.tx.select().from(schema.users),
      organizations: await scope.tx.select().from(schema.organizations),
      memberships: await scope.tx.select().from(schema.memberships),
      products: await scope.tx.select().from(schema.products),
    }));
    expect(seen.published?.id).toBe(A);
    expect(seen.draft).toBeNull();
    // Only the published store leaks through, never drafts of any merchant.
    expect(seen.allStores.map((s) => s.id)).toEqual([A]);
    expect(seen.users).toEqual([]);
    expect(seen.organizations).toEqual([]);
    expect(seen.memberships).toEqual([]);
    expect(seen.products).toEqual([]);

    // The public path can never write a store, published or not.
    await expect(
      withPublicScope(handle, (scope) =>
        scope.tx
          .insert(schema.stores)
          .values({ orgId: SEED_UUIDS.org, slug: 'anon-store', name: 'anonymous insert' }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '42501');
    const hijack = await withPublicScope(handle, (scope) =>
      scope.tx
        .update(schema.stores)
        .set({ name: 'defaced' })
        .where(sql`${schema.stores.id} = ${A}`)
        .returning(),
    );
    expect(hijack).toEqual([]);
  });

  it('user scope: own row, own organisations/rosters and own stores only (PII isolation)', async () => {
    const me = await withUserScope(handle, SEED_UUIDS.user, async (scope) => ({
      users: await scope.tx.select().from(schema.users),
      organizations: await scope.tx.select().from(schema.organizations),
      memberships: await scope.tx.select().from(schema.memberships),
      myStores: await storesRepository.listForUser(scope),
      rawStores: await scope.tx.select().from(schema.stores),
    }));
    // The other merchant's email is not readable from this scope.
    expect(me.users.map((u) => u.email)).toEqual([SEED.userEmail]);
    expect(me.organizations.map((o) => o.id)).toEqual([SEED_UUIDS.org]);
    expect(me.memberships.map((m) => m.userId)).toEqual([SEED_UUIDS.user]);
    expect(me.myStores.map((s) => s.slug).sort()).toEqual(['demo-drafts', 'demo-prints']);
    // Raw table access: own org's stores (incl. the draft) but NOT the other merchant's draft.
    expect(me.rawStores.map((s) => s.id).sort()).toEqual([A, B].sort());

    const other = await withUserScope(handle, USER2, async (scope) => ({
      users: await scope.tx.select().from(schema.users),
      myStores: await storesRepository.listForUser(scope),
      rawStores: await scope.tx.select().from(schema.stores),
      // Repository filters by membership, so the seed merchant's PUBLISHED store does not appear
      // in the dashboard list even though the public-read policy makes it SELECTable.
      publishedBySlug: await storesRepository.findPublishedBySlug(scope, SEED.storePublishedSlug),
      // Attempt to read / rewrite the seed merchant's identity rows: zero rows, no error.
      stolenEmail: await scope.tx
        .update(schema.users)
        .set({ email: 'attacker@example.com' })
        .where(sql`${schema.users.id} = ${SEED_UUIDS.user}`)
        .returning(),
      foreignMemberships: await scope.tx
        .select()
        .from(schema.memberships)
        .where(sql`${schema.memberships.orgId} = ${SEED_UUIDS.org}`),
    }));
    expect(other.users.map((u) => u.email)).toEqual(['other@example.com']);
    expect(other.myStores.map((s) => s.id)).toEqual([STORE2]);
    expect(other.rawStores.map((s) => s.id).sort()).toEqual([A, STORE2].sort()); // A is public
    expect(other.publishedBySlug?.id).toBe(A);
    expect(other.stolenEmail).toEqual([]);
    expect(other.foreignMemberships).toEqual([]);

    // An owner can create a store in their own organisation (M1 onboarding needs no service role)...
    const created = await withUserScope(handle, USER2, async (scope) => {
      const [row] = await scope.tx
        .insert(schema.stores)
        .values({ orgId: ORG2, slug: 'other-second', name: 'second store' })
        .returning();
      return row;
    });
    expect(created?.orgId).toBe(ORG2);
    // ...but not in someone else's organisation (WITH CHECK of stores_org_manager_insert).
    await expect(
      withUserScope(handle, USER2, (scope) =>
        scope.tx
          .insert(schema.stores)
          .values({ orgId: SEED_UUIDS.org, slug: 'smuggled-store', name: 'cross-org insert' }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '42501');
    // ...nor add themselves to someone else's organisation.
    await expect(
      withUserScope(handle, USER2, (scope) =>
        scope.tx.insert(schema.memberships).values({ orgId: SEED_UUIDS.org, userId: USER2 }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '42501');

    // A user scope exposes no store-scoped rows at all; products need withStoreScope.
    const products = await withUserScope(handle, SEED_UUIDS.user, (scope) =>
      scope.tx.select().from(schema.products),
    );
    expect(products).toEqual([]);

    // Unscoped app role (no user, no store) sees none of the identity tables.
    const unscoped = await handle.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE ${sql.identifier(APP_ROLE)}`);
      return {
        users: await tx.select().from(schema.users),
        organizations: await tx.select().from(schema.organizations),
        memberships: await tx.select().from(schema.memberships),
      };
    });
    expect(unscoped).toEqual({ users: [], organizations: [], memberships: [] });
  });

  // -------------------------------------------------------------------------
  // drizzle/0003: store writes under a user scope follow membership_role.
  // -------------------------------------------------------------------------
  const MEMBER3 = 'de000000-0000-4000-8000-0000000000f4';
  const ADMIN4 = 'de000000-0000-4000-8000-0000000000f5';

  it('user scope: a plain member reads but cannot write the organisation stores; admin/owner can', async () => {
    await withServiceScope(handle, async ({ tx }) => {
      await tx
        .insert(schema.users)
        .values([
          {
            id: MEMBER3,
            authUserId: 'de000000-0000-4000-8000-0000000000a3',
            email: 'm@example.com',
          },
          {
            id: ADMIN4,
            authUserId: 'de000000-0000-4000-8000-0000000000a4',
            email: 'a@example.com',
          },
        ])
        .onConflictDoNothing();
      await tx
        .insert(schema.memberships)
        .values([
          { orgId: ORG2, userId: MEMBER3, role: 'member' },
          { orgId: ORG2, userId: ADMIN4, role: 'admin' },
        ])
        .onConflictDoNothing();
    });

    // member: SELECT works (dashboard selector) ...
    const memberView = await withUserScope(handle, MEMBER3, async (scope) => ({
      myStores: await storesRepository.listForUser(scope),
      // ... UPDATE / DELETE are filtered to zero rows by stores_org_manager_update/delete ...
      renamed: await scope.tx
        .update(schema.stores)
        .set({ name: 'renamed by member' })
        .where(sql`${schema.stores.id} = ${STORE2}`)
        .returning(),
      deleted: await scope.tx
        .delete(schema.stores)
        .where(sql`${schema.stores.id} = ${STORE2}`)
        .returning(),
    }));
    expect(memberView.myStores.map((s) => s.id)).toContain(STORE2);
    expect(memberView.renamed).toEqual([]);
    expect(memberView.deleted).toEqual([]);
    // ... and INSERT is refused outright (WITH CHECK of stores_org_manager_insert).
    await expect(
      withUserScope(handle, MEMBER3, (scope) =>
        scope.tx
          .insert(schema.stores)
          .values({ orgId: ORG2, slug: 'member-store', name: 'member insert' }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '42501');

    // admin: full management of the organisation's stores.
    const adminRenamed = await withUserScope(handle, ADMIN4, (scope) =>
      scope.tx
        .update(schema.stores)
        .set({ name: 'renamed by admin' })
        .where(sql`${schema.stores.id} = ${STORE2}`)
        .returning(),
    );
    expect(adminRenamed.map((s) => s.name)).toEqual(['renamed by admin']);
    const adminCreated = await withUserScope(handle, ADMIN4, async (scope) => {
      const [row] = await scope.tx
        .insert(schema.stores)
        .values({ orgId: ORG2, slug: 'admin-store', name: 'admin insert' })
        .returning();
      return row;
    });
    expect(adminCreated?.orgId).toBe(ORG2);
    const adminDeleted = await withUserScope(handle, ADMIN4, (scope) =>
      scope.tx
        .delete(schema.stores)
        .where(sql`${schema.stores.id} = ${adminCreated?.id}`)
        .returning(),
    );
    expect(adminDeleted.map((s) => s.id)).toEqual([adminCreated?.id]);

    // The organisation owner (owner_id, owner membership) still manages stores; nobody outside
    // the organisation (the seed merchant) can touch them, whatever their own role elsewhere.
    const ownerRenamed = await withUserScope(handle, USER2, (scope) =>
      scope.tx
        .update(schema.stores)
        .set({ name: 'Other (draft)' })
        .where(sql`${schema.stores.id} = ${STORE2}`)
        .returning(),
    );
    expect(ownerRenamed).toHaveLength(1);
    const foreignRenamed = await withUserScope(handle, SEED_UUIDS.user, (scope) =>
      scope.tx
        .update(schema.stores)
        .set({ name: 'hijacked' })
        .where(sql`${schema.stores.id} = ${STORE2}`)
        .returning(),
    );
    expect(foreignRenamed).toEqual([]);

    // The policy set on stores is exactly the documented one.
    const policies = await handle.db.execute<{ policyname: string; cmd: string }>(
      sql`SELECT policyname, cmd FROM pg_policies WHERE tablename = 'stores' ORDER BY policyname`,
    );
    expect(policies).toEqual([
      { policyname: 'stores_org_manager_delete', cmd: 'DELETE' },
      { policyname: 'stores_org_manager_insert', cmd: 'INSERT' },
      { policyname: 'stores_org_manager_update', cmd: 'UPDATE' },
      { policyname: 'stores_org_member_read', cmd: 'SELECT' },
      { policyname: 'stores_published_public_read', cmd: 'SELECT' },
      { policyname: 'stores_tenant_isolation', cmd: 'ALL' },
    ]);
  });

  // -------------------------------------------------------------------------
  // M1 (drizzle/0005 + repositories): built-in accounts, sessions, store management.
  // A fresh merchant "alice" registers through the repository under her own user scope.
  // -------------------------------------------------------------------------
  const ALICE = randomUUID();
  const ALICE_EMAIL = 'alice@example.com';
  const ALICE_HASH = 'scrypt$32768$8$1$c2FsdA$aGFzaA';
  const ALICE_TOKEN = randomBytes(32).toString('hex');
  let aliceOrgId = '';

  it('accounts: registration under withUserScope with a pre-generated id creates user, credentials, org, owner membership and a session', async () => {
    const registered = await withUserScope(handle, ALICE, async (scope) => {
      const account = await accountsRepository.registerAccount(scope, {
        userId: ALICE,
        email: 'Alice@Example.com', // lower-cased defensively
        passwordHash: ALICE_HASH,
        orgName: "Alice's Prints",
      });
      const session = await sessionsRepository.createSession(scope, {
        tokenHash: tokenHashOf(ALICE_TOKEN),
        expiresAt: FAR_FUTURE,
        userAgent: 'x'.repeat(300),
      });
      return { account, session, me: await accountsRepository.getUser(scope) };
    });
    expect(registered.account.user).toMatchObject({ id: ALICE, email: ALICE_EMAIL });
    expect(registered.account.org.name).toBe("Alice's Prints");
    expect(registered.me).toEqual(registered.account.user);
    aliceOrgId = registered.account.org.id;

    await withServiceScope(handle, async ({ tx }) => {
      const [user] = await tx
        .select()
        .from(schema.users)
        .where(sql`id = ${ALICE}`);
      expect(user?.authUserId).toMatch(/^[0-9a-f-]{36}$/);
      const [cred] = await tx
        .select()
        .from(schema.userCredentials)
        .where(sql`user_id = ${ALICE}`);
      expect(cred?.passwordHash).toBe(ALICE_HASH);
      const [member] = await tx
        .select()
        .from(schema.memberships)
        .where(sql`user_id = ${ALICE}`);
      expect(member).toMatchObject({ orgId: aliceOrgId, role: 'owner' });
      const [session] = await tx
        .select()
        .from(schema.sessions)
        .where(sql`id = ${registered.session.id}`);
      expect(session?.userId).toBe(ALICE);
      expect(session?.userAgent).toHaveLength(256);
    });

    // Organisation role derivation.
    const orgs = await withUserScope(handle, ALICE, async (scope) => ({
      list: await organizationsRepository.listForUser(scope),
      manager: await organizationsRepository.managerRole(scope, aliceOrgId),
      foreign: await organizationsRepository.managerRole(scope, ORG2),
    }));
    expect(orgs.list).toEqual([
      { id: aliceOrgId, name: "Alice's Prints", role: 'owner', isOwner: true },
    ]);
    expect(orgs.manager).toBe('owner');
    expect(orgs.foreign).toBeNull();

    // Registering with an id that is NOT the scope's user is refused by RLS (users_self WITH CHECK).
    await expect(
      withUserScope(handle, USER2, (scope) =>
        accountsRepository.registerAccount(scope, {
          userId: randomUUID(),
          email: 'mallory@example.com',
          passwordHash: ALICE_HASH,
          orgName: 'Mallory',
        }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '42501');

    // Duplicate e-mail is a client conflict on the email field.
    const bob = randomUUID();
    await expect(
      withUserScope(handle, bob, (scope) =>
        accountsRepository.registerAccount(scope, {
          userId: bob,
          email: ALICE_EMAIL,
          passwordHash: ALICE_HASH,
          orgName: 'Bob',
        }),
      ),
    ).rejects.toSatisfy(appError('CONFLICT', { field: 'email' }));
  });

  it('accounts: another user cannot read or write alice credentials or sessions', async () => {
    const seen = await withUserScope(handle, USER2, async (scope) => ({
      credentials: await scope.tx.select().from(schema.userCredentials),
      sessions: await scope.tx.select().from(schema.sessions),
      revoked: await sessionsRepository.revokeSession(scope, tokenHashOf(ALICE_TOKEN)),
      rawRevoke: await scope.tx
        .update(schema.sessions)
        .set({ revokedAt: new Date() })
        .where(sql`user_id = ${ALICE}`)
        .returning(),
    }));
    expect(seen.credentials).toEqual([]);
    expect(seen.sessions).toEqual([]);
    expect(seen.revoked).toBe(false);
    expect(seen.rawRevoke).toEqual([]);
    await expect(
      withUserScope(handle, USER2, (scope) =>
        scope.tx.insert(schema.sessions).values({
          userId: ALICE,
          tokenHash: tokenHashOf('forged'),
          expiresAt: FAR_FUTURE,
        }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '42501');
    // The public scope sees neither table at all.
    const anon = await withPublicScope(handle, async (scope) => ({
      credentials: await scope.tx.select().from(schema.userCredentials),
      sessions: await scope.tx.select().from(schema.sessions),
    }));
    expect(anon).toEqual({ credentials: [], sessions: [] });
  });

  it('veilcommerce_login_lookup: works from the public scope; null for unknown and deleted users', async () => {
    const found = await withPublicScope(handle, (scope) =>
      accountsRepository.lookupLogin(scope, '  ALICE@example.com '),
    );
    expect(found).toEqual({ userId: ALICE, passwordHash: ALICE_HASH });
    const unknown = await withPublicScope(handle, (scope) =>
      accountsRepository.lookupLogin(scope, 'nobody@example.com'),
    );
    expect(unknown).toBeNull();

    await withServiceScope(handle, ({ tx }) =>
      tx
        .update(schema.users)
        .set({ deletedAt: new Date() })
        .where(sql`id = ${ALICE}`),
    );
    try {
      const deleted = await withPublicScope(handle, (scope) =>
        accountsRepository.lookupLogin(scope, ALICE_EMAIL),
      );
      expect(deleted).toBeNull();
      const deletedSession = await withPublicScope(handle, (scope) =>
        sessionsRepository.resolveSession(scope, tokenHashOf(ALICE_TOKEN)),
      );
      expect(deletedSession).toBeNull();
    } finally {
      await withServiceScope(handle, ({ tx }) =>
        tx
          .update(schema.users)
          .set({ deletedAt: null })
          .where(sql`id = ${ALICE}`),
      );
    }
  });

  it('veilcommerce_session_user_id: resolves live sessions, touches last_seen_at, null when revoked or expired', async () => {
    const hash = tokenHashOf(ALICE_TOKEN);
    const resolved = await withPublicScope(handle, (scope) =>
      sessionsRepository.resolveSession(scope, hash),
    );
    expect(resolved).toBe(ALICE);
    expect(
      await withPublicScope(handle, (scope) => sessionsRepository.resolveSession(scope, 'nope')),
    ).toBeNull();

    // last_seen_at is touched only when older than 5 minutes.
    const lastSeen = () =>
      withServiceScope(handle, async ({ tx }) => {
        const [row] = await tx
          .select({ lastSeenAt: schema.sessions.lastSeenAt })
          .from(schema.sessions)
          .where(sql`token_hash = ${hash}`);
        return row?.lastSeenAt ?? null;
      });
    const setLastSeen = (minutesAgo: number) =>
      withServiceScope(handle, ({ tx }) =>
        tx.execute(
          sql`UPDATE sessions SET last_seen_at = now() - make_interval(mins => ${minutesAgo}) WHERE token_hash = ${hash}`,
        ),
      );
    await setLastSeen(10);
    await withPublicScope(handle, (scope) => sessionsRepository.resolveSession(scope, hash));
    const touched = await lastSeen();
    expect(touched && Date.now() - touched.getTime()).toBeLessThan(60_000);
    await setLastSeen(1);
    const before = await lastSeen();
    await withPublicScope(handle, (scope) => sessionsRepository.resolveSession(scope, hash));
    expect(await lastSeen()).toEqual(before);

    // Expired session: null.
    const expiredToken = randomBytes(32).toString('hex');
    await withUserScope(handle, ALICE, (scope) =>
      sessionsRepository.createSession(scope, {
        tokenHash: tokenHashOf(expiredToken),
        expiresAt: new Date(Date.now() - 1000),
      }),
    );
    expect(
      await withPublicScope(handle, (scope) =>
        sessionsRepository.resolveSession(scope, tokenHashOf(expiredToken)),
      ),
    ).toBeNull();

    // Revoked session: null; revoking twice is a no-op; revokeAll clears the rest.
    const second = randomBytes(32).toString('hex');
    await withUserScope(handle, ALICE, (scope) =>
      sessionsRepository.createSession(scope, {
        tokenHash: tokenHashOf(second),
        expiresAt: FAR_FUTURE,
      }),
    );
    expect(
      await withUserScope(handle, ALICE, (scope) =>
        sessionsRepository.revokeSession(scope, tokenHashOf(second)),
      ),
    ).toBe(true);
    expect(
      await withUserScope(handle, ALICE, (scope) =>
        sessionsRepository.revokeSession(scope, tokenHashOf(second)),
      ),
    ).toBe(false);
    expect(
      await withPublicScope(handle, (scope) =>
        sessionsRepository.resolveSession(scope, tokenHashOf(second)),
      ),
    ).toBeNull();
    expect(
      await withPublicScope(handle, (scope) => sessionsRepository.resolveSession(scope, hash)),
    ).toBe(ALICE);
    const revokedAll = await withUserScope(handle, ALICE, (scope) =>
      sessionsRepository.revokeAllSessions(scope),
    );
    expect(revokedAll).toBe(2); // the original + the expired one; `second` was already revoked
    expect(
      await withPublicScope(handle, (scope) => sessionsRepository.resolveSession(scope, hash)),
    ).toBeNull();
  });

  it('stores repository: owner creates; member is FORBIDDEN (RLS 42501 underneath); admin and owner update', async () => {
    const created = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.create(scope, { orgId: aliceOrgId, slug: 'alice-prints', name: 'Alice' }),
    );
    expect(created).toMatchObject({
      slug: 'alice-prints',
      status: 'draft',
      currency: 'USD',
      role: 'owner',
      publishedAt: null,
      description: null,
      supportEmail: null,
    });

    // Slug collision is a client conflict on the slug field.
    await expect(
      withUserScope(handle, USER2, (scope) =>
        storesRepository.create(scope, { orgId: ORG2, slug: 'alice-prints', name: 'dup' }),
      ),
    ).rejects.toSatisfy(appError('CONFLICT', { field: 'slug' }));

    // Plain member of ORG2: create -> FORBIDDEN (RLS refused the insert), update -> FORBIDDEN.
    await expect(
      withUserScope(handle, MEMBER3, (scope) =>
        storesRepository.create(scope, { orgId: ORG2, slug: 'member-made', name: 'nope' }),
      ),
    ).rejects.toSatisfy(
      // The AppError keeps the driver error as `cause` (server-side only; never serialised).
      (e: unknown) =>
        appError('FORBIDDEN', { reason: 'rls' })(e) && pgCode((e as Error).cause) === '42501',
    );
    await expect(
      withUserScope(handle, MEMBER3, (scope) =>
        storesRepository.update(scope, STORE2, { name: 'renamed by member' }),
      ),
    ).rejects.toSatisfy(appError('FORBIDDEN', { reason: 'manager_role_required', role: 'member' }));
    // ...but can read it with their role.
    const memberView = await withUserScope(handle, MEMBER3, (scope) =>
      storesRepository.getForUser(scope, STORE2),
    );
    expect(memberView?.role).toBe('member');

    // Admin and owner update; the list carries the role.
    const byAdmin = await withUserScope(handle, ADMIN4, (scope) =>
      storesRepository.update(scope, STORE2, { name: 'renamed by admin (repo)' }),
    );
    expect(byAdmin).toMatchObject({ name: 'renamed by admin (repo)', role: 'admin' });
    const byOwner = await withUserScope(handle, USER2, (scope) =>
      storesRepository.update(scope, STORE2, { name: 'Other (draft)' }),
    );
    expect(byOwner).toMatchObject({ name: 'Other (draft)', role: 'owner' });
    const list = await withUserScope(handle, USER2, (scope) => storesRepository.listForUser(scope));
    expect(list.every((s) => s.role === 'owner' && s.orgId === ORG2)).toBe(true);

    // Other tenants' stores are null (no existence leak), including alice's draft for USER2.
    expect(
      await withUserScope(handle, USER2, (scope) => storesRepository.getForUser(scope, created.id)),
    ).toBeNull();
    expect(
      await withUserScope(handle, USER2, (scope) =>
        storesRepository.update(scope, created.id, { name: 'hijack' }),
      ),
    ).toBeNull();
    expect(
      await withUserScope(handle, ALICE, (scope) => storesRepository.getForUser(scope, STORE2)),
    ).toBeNull();
  });

  it('stores repository: description/support_email round-trip, slug fixed once ever published, published_at set once, public projection has no org_id', async () => {
    const [store] = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.listForUser(scope),
    );
    if (!store) throw new Error('alice has no store');

    const edited = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.update(scope, store.id, {
        description: 'Prints and planners.',
        supportEmail: 'help@alice.example',
        themeJson: { accentColor: '#112233' },
        slug: 'alice-shop',
      }),
    );
    expect(edited).toMatchObject({
      slug: 'alice-shop',
      description: 'Prints and planners.',
      supportEmail: 'help@alice.example',
      themeJson: { accentColor: '#112233' },
      status: 'draft',
    });

    // Hidden while draft.
    expect(
      await withPublicScope(handle, (scope) =>
        storesRepository.findPublishedBySlug(scope, 'alice-shop'),
      ),
    ).toBeNull();

    const published = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.update(scope, store.id, { status: 'published' }),
    );
    expect(published?.status).toBe('published');
    expect(published?.publishedAt).toBeInstanceOf(Date);
    const firstPublishedAt = published?.publishedAt;

    const publicRow = await withPublicScope(handle, (scope) =>
      storesRepository.findPublishedBySlug(scope, 'alice-shop'),
    );
    expect(publicRow).toEqual({
      id: store.id,
      slug: 'alice-shop',
      name: 'Alice',
      status: 'published',
      currency: 'USD',
      description: 'Prints and planners.',
      supportEmail: 'help@alice.example',
      themeJson: { accentColor: '#112233' },
      publishedAt: firstPublishedAt,
    });
    expect(publicRow).not.toHaveProperty('orgId');

    // Slug is fixed once the store has been published.
    await expect(
      withUserScope(handle, ALICE, (scope) =>
        storesRepository.update(scope, store.id, { slug: 'alice-renamed' }),
      ),
    ).rejects.toSatisfy(
      appError('INVALID_STATE_TRANSITION', {
        field: 'slug',
        reason: 'published_before',
        status: 'published',
      }),
    );
    // Same slug is not a change, so it is fine.
    const same = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.update(scope, store.id, { slug: 'alice-shop', description: null }),
    );
    expect(same).toMatchObject({ slug: 'alice-shop', description: null });

    // Unpublish -> hidden again, published_at kept; republish -> published_at NOT rewritten.
    const unpublished = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.update(scope, store.id, { status: 'draft' }),
    );
    expect(unpublished?.publishedAt).toEqual(firstPublishedAt);
    expect(
      await withPublicScope(handle, (scope) =>
        storesRepository.findPublishedBySlug(scope, 'alice-shop'),
      ),
    ).toBeNull();
    // ...and the slug stays fixed while unpublished: publish -> unpublish -> rename would otherwise
    // free a slug that has been public for another tenant to take.
    await expect(
      withUserScope(handle, ALICE, (scope) =>
        storesRepository.update(scope, store.id, { slug: 'alice-renamed' }),
      ),
    ).rejects.toSatisfy(
      appError('INVALID_STATE_TRANSITION', {
        field: 'slug',
        reason: 'published_before',
        status: 'draft',
      }),
    );
    expect(canChangeSlug(unpublished?.publishedAt ?? null)).toBe(false);
    expect(canChangeSlug(null)).toBe(true);

    const republished = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.update(scope, store.id, { status: 'published' }),
    );
    expect(republished?.publishedAt).toEqual(firstPublishedAt);
    const archived = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.update(scope, store.id, { status: 'archived' }),
    );
    expect(archived?.status).toBe('archived');
    expect(
      await withPublicScope(handle, (scope) =>
        storesRepository.findPublishedBySlug(scope, 'alice-shop'),
      ),
    ).toBeNull();
  });

  it('stores repository: status transitions follow ALLOWED_STORE_TRANSITIONS (archived restores to draft only)', async () => {
    expect(ALLOWED_STORE_TRANSITIONS).toEqual({
      draft: ['published', 'archived'],
      published: ['draft', 'archived'],
      archived: ['draft'],
    });
    const [store] = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.listForUser(scope),
    );
    if (!store) throw new Error('alice has no store');
    expect(store.status).toBe('archived'); // left there by the previous test
    const setStatus = (status: 'draft' | 'published' | 'archived') =>
      withUserScope(handle, ALICE, (scope) => storesRepository.update(scope, store.id, { status }));

    // archived -> published is not a direct arc.
    await expect(setStatus('published')).rejects.toSatisfy(
      appError('INVALID_STATE_TRANSITION', { field: 'status', from: 'archived', to: 'published' }),
    );
    // Same status again is a no-op, not an error.
    expect((await setStatus('archived'))?.status).toBe('archived');
    // archived -> draft -> archived -> draft -> published -> draft -> published -> archived.
    expect((await setStatus('draft'))?.status).toBe('draft');
    expect((await setStatus('archived'))?.status).toBe('archived');
    expect((await setStatus('draft'))?.status).toBe('draft');
    expect((await setStatus('published'))?.status).toBe('published');
    expect((await setStatus('draft'))?.status).toBe('draft');
    expect((await setStatus('published'))?.status).toBe('published');
    expect((await setStatus('archived'))?.status).toBe('archived');
    // A refused transition leaves the row untouched (and other fields in the same patch unapplied).
    await expect(
      withUserScope(handle, ALICE, (scope) =>
        storesRepository.update(scope, store.id, { status: 'published', name: 'not applied' }),
      ),
    ).rejects.toSatisfy(appError('INVALID_STATE_TRANSITION', { field: 'status' }));
    const after = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.getForUser(scope, store.id),
    );
    expect(after).toMatchObject({ status: 'archived', name: 'Alice' });
  });

  it('assertRestrictedLogin: the owner connection throws outside local and warns locally', async () => {
    await expect(assertRestrictedLogin(handle, { appEnv: 'sandbox' })).rejects.toThrow(
      UNRESTRICTED_LOGIN_MESSAGE,
    );
    await expect(assertRestrictedLogin(handle, { appEnv: 'production' })).rejects.toThrow(
      UNRESTRICTED_LOGIN_MESSAGE,
    );
    const logger = { warn: vi.fn() };
    const report = await assertRestrictedLogin(handle, { appEnv: 'local', logger });
    expect(report.restricted).toBe(false);
    // The migrating user owns every table directly, whatever its superuser status.
    expect(report.ownedTables).toEqual(expect.arrayContaining(['stores', 'users']));
    expect(report.inheritedOwner).toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[1]).toMatch(/APP_ENV=local/);
  });

  it('assertRestrictedLogin: an INHERIT login granted the owner role is refused (inherited table ownership)', async () => {
    const password = `inherit_${randomBytes(16).toString('hex')}`;
    const [ownerRow] = await admin<{ owner: string }[]>`SELECT current_user::text AS owner`;
    const owner = ownerRow?.owner;
    if (!owner) throw new Error('could not determine the migrating role');
    // Not a superuser, no BYPASSRLS, owns nothing itself: the two old checks would pass it.
    await admin.unsafe(
      `CREATE ROLE "${inheritLoginRole}" LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}'`,
    );
    await admin.unsafe(`GRANT "${owner}" TO "${inheritLoginRole}"`);
    const inherit = createDb(loginUrl(testDbUrl, inheritLoginRole, password), { max: 1 });
    loginHandles.push(inherit);

    await expect(assertRestrictedLogin(inherit, { appEnv: 'sandbox' })).rejects.toThrow(
      UNRESTRICTED_LOGIN_MESSAGE,
    );
    await expect(assertRestrictedLogin(inherit, { appEnv: 'sandbox' })).rejects.toThrow(
      /inherits ownership/,
    );
    const logger = { warn: vi.fn() };
    const report = await assertRestrictedLogin(inherit, { appEnv: 'local', logger });
    expect(report).toMatchObject({
      user: inheritLoginRole,
      superuser: false,
      bypassRls: false,
      inheritedOwner: true,
      restricted: false,
    });
    expect(report.ownedTables).toEqual(expect.arrayContaining(['stores', 'users']));
    expect(logger.warn).toHaveBeenCalledTimes(1);
    // The login really does bypass RLS on the tables it inherits: it reads every store directly.
    const all = await inherit.db.select().from(schema.stores);
    expect(all.length).toBeGreaterThanOrEqual(3);
  });

  it('provisionLoginRoles: idempotent restricted logins that pass assertRestrictedLogin and can only SET ROLE what they were granted', async () => {
    const apiPassword = `api_${randomBytes(16).toString('hex')}`;
    const workerPassword = `worker_${randomBytes(16).toString('hex')}`;
    const options = { apiRole: apiLoginRole, workerRole: workerLoginRole };

    await expect(
      provisionLoginRoles(adminUrl, { ...options, apiPassword: 'short', workerPassword }),
    ).rejects.toThrow(/VEIL_API_DB_PASSWORD/);
    await expect(
      provisionLoginRoles(adminUrl, {
        ...options,
        apiPassword,
        workerPassword: `${workerPassword}!`,
      }),
    ).rejects.toThrow(/VEIL_WORKER_DB_PASSWORD/);

    // Run twice (second run rotates the api password) - both must succeed.
    const first = await provisionLoginRoles(testDbUrl, {
      ...options,
      apiPassword: `${apiPassword}old`,
      workerPassword,
    });
    const result = await provisionLoginRoles(testDbUrl, {
      ...options,
      apiPassword,
      workerPassword,
    });
    expect(result.api).toEqual({
      role: apiLoginRole,
      grantedRole: APP_ROLE,
      redactedUrl: loginUrl(testDbUrl, apiLoginRole, '***'),
    });
    expect(result.worker.grantedRole).toBe(SERVICE_ROLE);
    expect(result.api.redactedUrl).toContain(':***@');
    expect(result.api.redactedUrl).not.toContain(apiPassword);
    expect(first.drizzleSchemaGranted).toBe(true);

    const roles = await admin<
      {
        rolname: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
        rolinherit: boolean;
        rolcanlogin: boolean;
        rolcreaterole: boolean;
        rolcreatedb: boolean;
      }[]
    >`SELECT rolname, rolsuper, rolbypassrls, rolinherit, rolcanlogin, rolcreaterole, rolcreatedb
        FROM pg_roles WHERE rolname IN (${apiLoginRole}, ${workerLoginRole}) ORDER BY rolname`;
    expect(roles).toEqual([
      {
        rolname: apiLoginRole,
        rolsuper: false,
        rolbypassrls: false,
        rolinherit: false,
        rolcanlogin: true,
        rolcreaterole: false,
        rolcreatedb: false,
      },
      {
        rolname: workerLoginRole,
        rolsuper: false,
        rolbypassrls: false,
        rolinherit: false,
        rolcanlogin: true,
        rolcreaterole: false,
        rolcreatedb: false,
      },
    ]);

    // API login: restricted, works through the scope helpers, cannot touch tables on its own and
    // cannot assume the service role.
    const api = createDb(loginUrl(testDbUrl, apiLoginRole, apiPassword), { max: 1 });
    loginHandles.push(api);
    const apiReport = await assertRestrictedLogin(api, { appEnv: 'sandbox' });
    expect(apiReport).toEqual({
      user: apiLoginRole,
      superuser: false,
      bypassRls: false,
      ownedTables: [],
      inheritedOwner: false,
      privilegedMemberships: [],
      restricted: true,
    });
    const published = await withPublicScope(api, (scope) =>
      storesRepository.findPublishedBySlug(scope, SEED.storePublishedSlug),
    );
    expect(published?.id).toBe(A);
    const mine = await withUserScope(api, SEED_UUIDS.user, (scope) =>
      storesRepository.listForUser(scope),
    );
    expect(mine.map((s) => s.slug).sort()).toEqual(['demo-drafts', 'demo-prints']);
    await expect(api.db.select().from(schema.stores)).rejects.toSatisfy(
      (e: unknown) => pgCode(e) === '42501',
    );
    await expect(withServiceScope(api, async () => 1)).rejects.toSatisfy(
      (e: unknown) => pgCode(e) === '42501',
    );

    // Worker login: service role only. Membership of a BYPASSRLS role is itself a way out of RLS
    // (`SET ROLE veilcommerce_service`), so the default check refuses it; only a caller that is the
    // worker / issuer by design may allow exactly that membership.
    const worker = createDb(loginUrl(testDbUrl, workerLoginRole, workerPassword), { max: 1 });
    loginHandles.push(worker);
    await expect(assertRestrictedLogin(worker, { appEnv: 'sandbox' })).rejects.toThrow(
      `member of superuser/BYPASSRLS role "${SERVICE_ROLE}"`,
    );
    const refused = await assertRestrictedLogin(worker, { appEnv: 'local', logger: { warn() {} } });
    expect(refused).toMatchObject({
      restricted: false,
      privilegedMemberships: [SERVICE_ROLE],
      ownedTables: [],
    });
    const workerReport = await assertRestrictedLogin(worker, {
      appEnv: 'sandbox',
      allowMembershipOf: [SERVICE_ROLE],
    });
    expect(workerReport).toMatchObject({ restricted: true, privilegedMemberships: [] });
    const all = await withServiceScope(worker, ({ tx }) => tx.select().from(schema.stores));
    expect(all.length).toBeGreaterThanOrEqual(3);
    await expect(withPublicScope(worker, async () => 1)).rejects.toSatisfy(
      (e: unknown) => pgCode(e) === '42501',
    );
  });

  // -------------------------------------------------------------------------
  // M2 (drizzle/0006 + the catalogue repositories): product CRUD, the upload quarantine state
  // machine, version allocation under concurrency and the public-catalogue scope.
  //
  // These run last, after the assertions that pin the seeded catalogue of store A
  // ('RLS: the app role only sees and writes the scoped store' expects exactly the seeded product),
  // because they add products to A.
  // -------------------------------------------------------------------------
  /**
   * Every tenant table a storefront transaction must not touch: `TENANT_TABLES` minus `stores`
   * (a published store row is public data) and `products` (the catalogue itself). The first seven
   * are the set M2_DESIGN section 5.2 names; the last four were added because the rule is "the
   * storefront scope reads the catalogue and nothing else" - see the 0006 header.
   */
  const RESTRICTED_TABLES = [...TENANT_TABLES]
    .filter((t) => t !== 'stores' && t !== 'products')
    .sort();
  /** Set by the CRUD test and reused by the publish / asset / storefront tests below. */
  let widgetId = '';
  let draftOnlyId = '';

  it('0006: asset_state, the nullable upload columns, the (product_id, state) index, veilcommerce_scope_kind and the RESTRICTIVE public-catalogue policies all exist', async () => {
    const labels = await handle.db.execute<{ enumlabel: string }>(
      sql`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
          WHERE t.typname = 'asset_state' ORDER BY e.enumsortorder`,
    );
    expect(labels.map((r) => r.enumlabel)).toEqual([...schema.ASSET_STATES]);

    const columns = await handle.db.execute<{
      column_name: string;
      is_nullable: string;
      comment: string | null;
    }>(
      sql`SELECT c.column_name, c.is_nullable,
                 col_description(format('%I.%I', c.table_schema, c.table_name)::regclass, c.ordinal_position) AS comment
          FROM information_schema.columns c
          WHERE c.table_schema = 'public' AND c.table_name = 'product_assets'
            AND c.column_name IN ('state', 'quarantine_reason', 'intent_expires_at', 'verified_at', 'updated_at', 'content_hash', 'size_bytes')
          ORDER BY c.column_name`,
    );
    expect(columns.map((c) => [c.column_name, c.is_nullable])).toEqual([
      // content_hash / size_bytes became nullable: they are unknown while an upload is pending.
      ['content_hash', 'YES'],
      ['intent_expires_at', 'YES'],
      ['quarantine_reason', 'YES'],
      ['size_bytes', 'YES'],
      ['state', 'NO'],
      ['updated_at', 'NO'],
      ['verified_at', 'YES'],
    ]);
    expect(columns.find((c) => c.column_name === 'state')?.comment).toMatch(/NOT malware scanning/);
    expect(columns.find((c) => c.column_name === 'quarantine_reason')?.comment).toMatch(
      /Never raw bytes/,
    );

    const indexes = await handle.db.execute<{ indexname: string }>(
      sql`SELECT indexname FROM pg_indexes WHERE tablename = 'product_assets' ORDER BY 1`,
    );
    expect(indexes.map((i) => i.indexname)).toContain('product_assets_product_state_idx');

    // The migration backfilled the pre-M2 rows instead of leaving them `pending`, which would have
    // silently made the seeded published product unpublishable.
    const seeded = await withServiceScope(handle, async ({ tx }) => {
      const [row] = await tx
        .select()
        .from(schema.productAssets)
        .where(sql`id = ${SEED_UUIDS.assetPdfV1}`);
      return row;
    });
    expect(seeded?.state).toBe('verified');
    expect(seeded?.verifiedAt).toBeInstanceOf(Date);

    // Drizzle snapshots do not record RLS at all, so `drizzle-kit generate` can never notice a
    // dropped or changed policy: these assertions are the only regression guard there is.
    const restrictive = await handle.db.execute<{
      tablename: string;
      policyname: string;
      cmd: string;
      permissive: string;
      roles: string;
      qual: string | null;
      with_check: string | null;
    }>(
      sql`SELECT tablename, policyname, cmd, permissive, roles::text AS roles, qual, with_check
          FROM pg_policies WHERE policyname LIKE '%_not_public_catalog' ORDER BY tablename`,
    );
    expect(restrictive.map((p) => p.tablename)).toEqual(RESTRICTED_TABLES);
    for (const policy of restrictive) {
      expect([policy.policyname, policy.permissive, policy.cmd, policy.roles]).toEqual([
        `${policy.tablename}_not_public_catalog`,
        'RESTRICTIVE',
        'ALL',
        '{veilcommerce_app}',
      ]);
      // Both halves present and identical: a restrictive FOR ALL policy with only USING would let
      // a storefront transaction WRITE the table it cannot read.
      expect(policy.qual).toMatch(/veilcommerce_scope_kind\(\) <> 'public_catalog'/);
      expect(policy.with_check).toEqual(policy.qual);
    }
    // products deliberately has no restrictive policy: the storefront must read it.
    expect(
      await handle.db.execute<{ policyname: string }>(
        sql`SELECT policyname FROM pg_policies WHERE tablename = 'products' ORDER BY 1`,
      ),
    ).toEqual([{ policyname: 'products_tenant_isolation' }]);

    const auditPolicies = await handle.db.execute<{ policyname: string; cmd: string }>(
      sql`SELECT policyname, cmd FROM pg_policies WHERE tablename = 'audit_events' ORDER BY policyname`,
    );
    expect(auditPolicies).toEqual([
      { policyname: 'audit_events_not_public_catalog', cmd: 'ALL' },
      { policyname: 'audit_events_org_member_insert', cmd: 'INSERT' },
      { policyname: 'audit_events_tenant_isolation', cmd: 'ALL' },
    ]);

    // The third and fourth SECURITY DEFINER functions, held to the same shape as the two from 0005:
    // STABLE, a pinned search_path, EXECUTE for the two documented roles and for nobody else. A
    // SECURITY DEFINER function left executable by PUBLIC is a cross-tenant read with extra steps.
    const definers = await handle.db.execute<{
      proname: string;
      prosecdef: boolean;
      provolatile: string;
      proconfig: string[] | null;
      app_exec: boolean;
      service_exec: boolean;
      public_exec: boolean;
      comment: string | null;
    }>(
      sql`SELECT p.proname, p.prosecdef, p.provolatile, p.proconfig,
                 has_function_privilege('veilcommerce_app', p.oid, 'EXECUTE') AS app_exec,
                 has_function_privilege('veilcommerce_service', p.oid, 'EXECUTE') AS service_exec,
                 has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
                 obj_description(p.oid, 'pg_proc') AS comment
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname IN ('veilcommerce_scope_kind', 'veilcommerce_published_asset_metadata')
          ORDER BY p.proname`,
    );
    expect(definers.map((f) => f.proname)).toEqual([
      'veilcommerce_published_asset_metadata',
      'veilcommerce_scope_kind',
    ]);
    for (const fn of definers) {
      expect([
        fn.proname,
        fn.prosecdef,
        fn.provolatile,
        fn.app_exec,
        fn.service_exec,
        fn.public_exec,
      ]).toEqual([fn.proname, true, 's', true, true, false]);
      expect(fn.proconfig, fn.proname).toEqual(['search_path=public, pg_temp']);
      expect(fn.comment, fn.proname).toMatch(/SECURITY DEFINER/);
    }

    // The buyer-visible projection of section 5.2.1. Its RETURNS TABLE list is the enforcement
    // point for "never object_key": a caller cannot ask for a column the function does not declare,
    // so widening it is a schema change that fails this assertion rather than a quiet leak.
    const [projection] = await handle.db.execute<{
      result: string;
      args: string;
      prosrc: string;
    }>(
      sql`SELECT pg_get_function_result(p.oid) AS result,
                 pg_get_function_arguments(p.oid) AS args,
                 p.prosrc
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'veilcommerce_published_asset_metadata'`,
    );
    expect(projection?.args).toBe('p_store_id uuid, p_product_id uuid');
    expect(projection?.result).toBe('TABLE(file_name text, size_bytes bigint, content_type text)');
    expect(projection?.prosrc).not.toMatch(/object_key|content_hash/);
    // SECURITY DEFINER means the arguments are not authority: the scope decides the tenant.
    expect(projection?.prosrc).toMatch(/veilcommerce_current_store_id\(\)/);

    // withStoreScope sets the kind explicitly, so no policy decision ever rests on a NULL.
    const kinds = await Promise.all([
      withStoreScope(handle, A, async ({ tx }) => {
        const [row] = await tx.execute<{ kind: string | null }>(
          sql`SELECT veilcommerce_scope_kind() AS kind`,
        );
        return row?.kind ?? null;
      }),
      withPublicStoreScope(handle, A, async ({ tx }) => {
        const [row] = await tx.execute<{ kind: string | null }>(
          sql`SELECT veilcommerce_scope_kind() AS kind`,
        );
        return row?.kind ?? null;
      }),
      withPublicScope(handle, async ({ tx }) => {
        const [row] = await tx.execute<{ kind: string | null }>(
          sql`SELECT veilcommerce_scope_kind() AS kind`,
        );
        return row?.kind ?? null;
      }),
    ]);
    expect(kinds).toEqual(['tenant', 'public_catalog', null]);
  });

  it('M2 products: currency comes from the scoped store, duplicate slugs CONFLICT, CHECK violations are VALIDATION_FAILED, another tenant sees nothing', async () => {
    const created = await withStoreScope(handle, A, (scope) =>
      productsRepository.create(scope, {
        slug: 'm2-widget',
        title: 'M2 widget',
        description: 'plain text only',
        priceMinor: 1234n,
      }),
    );
    widgetId = created.id;
    expect(created).toMatchObject({
      slug: 'm2-widget',
      status: 'draft',
      // Never supplied by the caller: NewProductInput has no `currency` field at all.
      currency: 'USD',
      priceMinor: 1234n,
      publishedAt: null,
      storeId: A,
    });

    // Before M2 `create` did not call translatePgError, so this was an unmapped 23505 -> HTTP 500.
    await expect(
      withStoreScope(handle, A, (scope) =>
        productsRepository.create(scope, {
          slug: 'm2-widget',
          title: 'duplicate',
          priceMinor: 1n,
        }),
      ),
    ).rejects.toSatisfy(appError('CONFLICT', { field: 'slug' }));

    // ...and 23514 was unmapped too. The API validates price in zod, so this is a backstop.
    await expect(
      withStoreScope(handle, A, (scope) =>
        productsRepository.create(scope, {
          slug: 'm2-negative',
          title: 'negative',
          priceMinor: -1n,
        }),
      ),
    ).rejects.toSatisfy(appError('VALIDATION_FAILED', { field: 'priceMinor' }));

    // The same slug in another store is fine (unique is per store, not global).
    const otherTenant = await withStoreScope(handle, B, (scope) =>
      productsRepository.create(scope, { slug: 'm2-widget', title: 'B widget', priceMinor: 50n }),
    );
    expect(otherTenant.storeId).toBe(B);

    // A product of store A is simply not there for store B: null, never an error, never a leak.
    const fromB = await withStoreScope(handle, B, async (scope) => ({
      byId: await productsRepository.getById(scope, widgetId),
      updated: await productsRepository.update(scope, widgetId, { title: 'hijacked' }),
      transitioned: await productsRepository.transition(scope, widgetId, 'published'),
      verifiedAssets: await productsRepository.countVerifiedAssets(scope, widgetId),
    }));
    expect(fromB).toEqual({
      byId: null,
      updated: null,
      transitioned: null,
      verifiedAssets: 0,
    });

    // Field update, and the slug is still free to change while the product has never been published.
    const edited = await withStoreScope(handle, A, (scope) =>
      productsRepository.update(scope, widgetId, {
        title: 'M2 widget (edited)',
        priceMinor: 999n,
        slug: 'm2-widget-renamed',
      }),
    );
    expect(edited).toMatchObject({
      title: 'M2 widget (edited)',
      priceMinor: 999n,
      slug: 'm2-widget-renamed',
      currency: 'USD',
    });
    expect(canChangeProductSlug(edited?.publishedAt ?? null)).toBe(true);
    // An empty patch is a no-op, not an UPDATE.
    expect(
      await withStoreScope(handle, A, (scope) => productsRepository.update(scope, widgetId, {})),
    ).toMatchObject({ title: 'M2 widget (edited)' });
  });

  it('M2 products: keyset pagination on (created_at, id) with a status filter, and a rejected cursor', async () => {
    const draft = await withStoreScope(handle, A, (scope) =>
      productsRepository.create(scope, {
        slug: 'm2-draft-only',
        title: 'Draft only',
        priceMinor: 1n,
      }),
    );
    draftOnlyId = draft.id;

    const page1 = await withStoreScope(handle, A, (scope) =>
      productsRepository.list(scope, { limit: 2 }),
    );
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toEqual(expect.any(String));
    const page2 = await withStoreScope(handle, A, (scope) =>
      productsRepository.list(scope, { limit: 2, cursor: page1.nextCursor }),
    );
    // Three products in store A by now: the seeded one, m2-widget-renamed and m2-draft-only.
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    const slugs = [...page1.items, ...page2.items].map((p) => p.slug);
    expect(new Set(slugs).size).toBe(3);
    expect(slugs).toContain('m2-draft-only');

    const published = await withStoreScope(handle, A, (scope) =>
      productsRepository.list(scope, { status: 'published' }),
    );
    expect(published.items.map((p) => p.slug)).toEqual([SEED.productSlug]);

    // A limit above the maximum is clamped rather than honoured.
    const clamped = await withStoreScope(handle, A, (scope) =>
      productsRepository.list(scope, { limit: 10_000 }),
    );
    expect(clamped.items).toHaveLength(3);

    await expect(
      withStoreScope(handle, A, (scope) =>
        productsRepository.list(scope, { cursor: 'not-a-cursor' }),
      ),
    ).rejects.toSatisfy(appError('VALIDATION_FAILED', { field: 'cursor' }));
  });

  it('M2 assets: pending -> verified | quarantined, no exit from quarantined, a verified file is never deleted', async () => {
    const intent = async (fileName: string) =>
      withStoreScope(handle, A, async (scope) => {
        const version = await productAssetsRepository.nextVersion(scope, widgetId);
        if (version === null) throw new Error('product not visible');
        return productAssetsRepository.createPending(scope, {
          productId: widgetId,
          objectKey: `stores/${A}/products/${widgetId}/assets/${fileName}/v${version}/${fileName}`,
          version,
          fileName,
          contentType: 'application/pdf',
          intentExpiresAt: FAR_FUTURE,
        });
      });

    const pending = await intent('first.pdf');
    expect(pending).toMatchObject({
      state: 'pending',
      version: 1,
      contentHash: null,
      sizeBytes: null,
      verifiedAt: null,
      quarantineReason: null,
    });
    expect(pending?.intentExpiresAt).toBeInstanceOf(Date);
    const pendingId = pending?.id ?? '';

    // A pending upload does not count towards publishing.
    expect(
      await withStoreScope(handle, A, (scope) =>
        productsRepository.countVerifiedAssets(scope, widgetId),
      ),
    ).toBe(0);

    const verified = await withStoreScope(handle, A, (scope) =>
      productAssetsRepository.markVerified(scope, pendingId, {
        contentHash: SHA256_EMPTY,
        sizeBytes: 2048n,
      }),
    );
    expect(verified).toMatchObject({
      state: 'verified',
      contentHash: SHA256_EMPTY,
      sizeBytes: 2048n,
      intentExpiresAt: null,
      quarantineReason: null,
    });
    expect(verified?.verifiedAt).toBeInstanceOf(Date);

    // Verifying twice is a state error, not a silent overwrite of an immutable version.
    await expect(
      withStoreScope(handle, A, (scope) =>
        productAssetsRepository.markVerified(scope, pendingId, {
          contentHash: SHA256_EMPTY,
          sizeBytes: 1n,
        }),
      ),
    ).rejects.toSatisfy(appError('INVALID_STATE_TRANSITION', { from: 'verified', to: 'verified' }));
    // ...and a verified file can never be deleted: order_items freeze the version they sold.
    await expect(
      withStoreScope(handle, A, (scope) => productAssetsRepository.deleteById(scope, pendingId)),
    ).rejects.toSatisfy(appError('INVALID_STATE_TRANSITION', { from: 'verified', to: 'deleted' }));

    // A failed verification: the row stays with a machine-readable reason, the version is burned.
    const bad = await intent('fake.pdf');
    const quarantined = await withStoreScope(handle, A, (scope) =>
      productAssetsRepository.markQuarantined(scope, bad?.id ?? '', 'signature_mismatch'),
    );
    expect(quarantined).toMatchObject({
      state: 'quarantined',
      quarantineReason: 'signature_mismatch',
      contentHash: null,
      verifiedAt: null,
    });
    expect(quarantined?.version).toBe(2);
    // There is no transition out of quarantined in M2.
    await expect(
      withStoreScope(handle, A, (scope) =>
        productAssetsRepository.markVerified(scope, quarantined?.id ?? '', {
          contentHash: SHA256_EMPTY,
          sizeBytes: 1n,
        }),
      ),
    ).rejects.toSatisfy(
      appError('INVALID_STATE_TRANSITION', { from: 'quarantined', to: 'verified' }),
    );
    // Versions are monotonic but not gapless: the quarantined v2 burned its number, so the next
    // intent is v3 even though only one asset is usable.
    const abandoned = await intent('abandoned.pdf');
    expect(abandoned?.version).toBe(3);

    // A quarantined row may be cleaned up, and so may an abandoned pending one. Deleting a row does
    // free its number again - the no-reuse guarantee only holds while the row is kept.
    for (const id of [quarantined?.id ?? '', abandoned?.id ?? '']) {
      expect(
        await withStoreScope(handle, A, (scope) => productAssetsRepository.deleteById(scope, id)),
      ).toBe(true);
    }
    expect(
      await withStoreScope(handle, A, (scope) =>
        productAssetsRepository.nextVersion(scope, widgetId),
      ),
    ).toBe(2);

    // Another tenant's asset id is simply not there.
    const fromB = await withStoreScope(handle, B, async (scope) => ({
      byId: await productAssetsRepository.getById(scope, pendingId),
      list: await productAssetsRepository.listForProduct(scope, widgetId),
      deleted: await productAssetsRepository.deleteById(scope, pendingId),
      verified: await productAssetsRepository.markVerified(scope, pendingId, {
        contentHash: SHA256_EMPTY,
        sizeBytes: 1n,
      }),
      nextVersion: await productAssetsRepository.nextVersion(scope, widgetId),
    }));
    expect(fromB).toEqual({
      byId: null,
      list: [],
      deleted: false,
      verified: null,
      nextVersion: null,
    });

    // The CHECKs behind the state machine, probed directly under the service role.
    await withRollback(handle, async (tx) => {
      const base = {
        storeId: A,
        productId: widgetId,
        objectKey: 'probe/key',
        version: 90,
        fileName: 'probe.pdf',
      };
      // verified without a hash / size
      await expect(
        tx.transaction((sp) =>
          sp.insert(schema.productAssets).values({ ...base, state: 'verified' }),
        ),
      ).rejects.toSatisfy((e: unknown) => pgCode(e) === '23514');
      // a quarantine reason on a row that is not quarantined
      await expect(
        tx.transaction((sp) =>
          sp
            .insert(schema.productAssets)
            .values({ ...base, state: 'pending', quarantineReason: 'signature_mismatch' }),
        ),
      ).rejects.toSatisfy((e: unknown) => pgCode(e) === '23514');
      // a malformed digest is still refused now that content_hash is nullable
      await expect(
        tx.transaction((sp) =>
          sp
            .insert(schema.productAssets)
            .values({ ...base, state: 'pending', contentHash: 'not-a-sha256' }),
        ),
      ).rejects.toSatisfy((e: unknown) => pgCode(e) === '23514');
      // ...and a NULL digest on a pending row is fine, which is the whole point of the change
      await tx.insert(schema.productAssets).values({ ...base, state: 'pending' });
    });
  });

  it('M2 assets: two concurrent version allocations both succeed with distinct versions (row lock on the product)', async () => {
    const product = await withStoreScope(handle, A, (scope) =>
      productsRepository.create(scope, { slug: 'm2-concurrent', title: 'Race', priceMinor: 1n }),
    );
    const allocate = (n: number) =>
      withStoreScope(handle, A, async (scope) => {
        const version = await productAssetsRepository.nextVersion(scope, product.id);
        if (version === null) throw new Error('product not visible');
        const row = await productAssetsRepository.createPending(scope, {
          productId: product.id,
          objectKey: `stores/${A}/products/${product.id}/assets/race-${n}/v${version}/race.pdf`,
          version,
          fileName: `race-${n}.pdf`,
          contentType: 'application/pdf',
          intentExpiresAt: FAR_FUTURE,
        });
        return row?.version ?? null;
      });

    // Without `SELECT ... FOR UPDATE` on the product both transactions read the same max(version)
    // and the loser dies on product_assets_product_id_version_unique (23505).
    const versions = await Promise.all([allocate(1), allocate(2)]);
    expect(versions.every((v) => typeof v === 'number')).toBe(true);
    expect(new Set(versions).size).toBe(2);
    expect([...versions].sort()).toEqual([1, 2]);
  });

  it('M2 publish guard: publishing needs a verified asset, the slug freezes on first publish, archived restores to draft only', async () => {
    expect(ALLOWED_PRODUCT_TRANSITIONS).toEqual({
      draft: ['published', 'archived'],
      published: ['draft', 'archived'],
      archived: ['draft'],
    });

    // m2-draft-only has no assets at all.
    await expect(
      withStoreScope(handle, A, (scope) =>
        productsRepository.transition(scope, draftOnlyId, 'published'),
      ),
    ).rejects.toSatisfy(
      appError('UNPROCESSABLE', { field: 'status', reason: 'verified_asset_required' }),
    );
    expect(
      (await withStoreScope(handle, A, (scope) => productsRepository.getById(scope, draftOnlyId)))
        ?.status,
    ).toBe('draft');

    // m2-widget-renamed has one verified asset from the test above.
    expect(
      await withStoreScope(handle, A, (scope) =>
        productsRepository.countVerifiedAssets(scope, widgetId),
      ),
    ).toBe(1);
    const published = await withStoreScope(handle, A, (scope) =>
      productsRepository.transition(scope, widgetId, 'published'),
    );
    expect(published?.status).toBe('published');
    expect(published?.publishedAt).toBeInstanceOf(Date);
    const firstPublishedAt = published?.publishedAt;

    // The slug is fixed for good from the first publish, exactly like a store's.
    await expect(
      withStoreScope(handle, A, (scope) =>
        productsRepository.update(scope, widgetId, { slug: 'm2-widget-again' }),
      ),
    ).rejects.toSatisfy(
      appError('INVALID_STATE_TRANSITION', { field: 'slug', reason: 'published_before' }),
    );
    // Repeating the same slug is not a change, so it is accepted.
    expect(
      await withStoreScope(handle, A, (scope) =>
        productsRepository.update(scope, widgetId, { slug: 'm2-widget-renamed' }),
      ),
    ).toMatchObject({ slug: 'm2-widget-renamed' });

    // Asking for the current status again is a no-op, not an error.
    expect(
      (
        await withStoreScope(handle, A, (scope) =>
          productsRepository.transition(scope, widgetId, 'published'),
        )
      )?.status,
    ).toBe('published');

    const unpublished = await withStoreScope(handle, A, (scope) =>
      productsRepository.transition(scope, widgetId, 'draft'),
    );
    expect(unpublished?.publishedAt).toEqual(firstPublishedAt);
    const archived = await withStoreScope(handle, A, (scope) =>
      productsRepository.transition(scope, widgetId, 'archived'),
    );
    expect(archived?.status).toBe('archived');
    await expect(
      withStoreScope(handle, A, (scope) =>
        productsRepository.transition(scope, widgetId, 'published'),
      ),
    ).rejects.toSatisfy(
      appError('INVALID_STATE_TRANSITION', { field: 'status', from: 'archived', to: 'published' }),
    );
    // archived -> draft -> published, and published_at is still the first one.
    await withStoreScope(handle, A, (scope) =>
      productsRepository.transition(scope, widgetId, 'draft'),
    );
    const republished = await withStoreScope(handle, A, (scope) =>
      productsRepository.transition(scope, widgetId, 'published'),
    );
    expect(republished?.publishedAt).toEqual(firstPublishedAt);
  });

  it('M2 storefront: a public-catalogue scope sees published products and ZERO product_assets rows, while a store scope on the same store sees them', async () => {
    const merchantView = await withStoreScope(handle, A, async (scope) => ({
      assets: await productAssetsRepository.listForProduct(scope, widgetId),
      allAssets: await scope.tx.select().from(schema.productAssets),
      products: await productsRepository.list(scope),
    }));
    // The merchant really can see the object keys; that is what the storefront must not.
    expect(merchantView.assets).toHaveLength(1);
    expect(merchantView.assets[0]?.objectKey).toContain(`stores/${A}/products/${widgetId}/`);
    expect(merchantView.allAssets.length).toBeGreaterThanOrEqual(2);
    // Four products in store A by now: the seeded one and m2-widget-renamed published,
    // m2-draft-only and m2-concurrent still draft.
    expect(merchantView.products.items.map((p) => `${p.slug}:${p.status}`).sort()).toEqual([
      'm2-concurrent:draft',
      'm2-draft-only:draft',
      'm2-widget-renamed:published',
      `${SEED.productSlug}:published`,
    ]);

    const buyerView = await withPublicStoreScope(handle, A, async (scope) => ({
      list: await publicCatalogRepository.listPublishedProducts(scope),
      bySlug: await publicCatalogRepository.getPublishedProductBySlug(scope, 'm2-widget-renamed'),
      draftBySlug: await publicCatalogRepository.getPublishedProductBySlug(scope, 'm2-draft-only'),
      unknownBySlug: await publicCatalogRepository.getPublishedProductBySlug(
        scope,
        'no-such-thing',
      ),
      cart: await publicCatalogRepository.listPublishedForCart(scope, [
        'm2-widget-renamed',
        'm2-draft-only',
        'm2-widget-renamed',
      ]),
      // The decisive assertion: the whole table is gone, not merely unselected.
      rawAssets: await scope.tx.select().from(schema.productAssets),
      // ...and yet, in the SAME transaction, the three buyer-visible columns are reachable through
      // the SECURITY DEFINER projection of section 5.2.1. That is the whole point: the storefront
      // never needs a tenant scope, so the restrictive policy above is not merely advisory.
      assetMetadata: await publicCatalogRepository.listPublishedAssetMetadata(scope, widgetId),
      rawOrders: await scope.tx.select().from(schema.orders),
      rawOrderItems: await scope.tx.select().from(schema.orderItems),
      rawPaymentAccounts: await scope.tx.select().from(schema.paymentAccounts),
      rawPaymentAttempts: await scope.tx.select().from(schema.paymentAttempts),
      rawEntitlements: await scope.tx.select().from(schema.entitlements),
      rawDownloadTokens: await scope.tx.select().from(schema.downloadTokens),
      // A raw product read is NOT status-filtered by RLS - that is the repository's job - so this
      // documents exactly how much the restrictive policy does and does not cover.
      rawProducts: await scope.tx.select().from(schema.products),
    }));
    expect(buyerView.rawAssets).toEqual([]);
    expect(buyerView.assetMetadata).toEqual([
      { fileName: 'first.pdf', sizeBytes: 2048n, contentType: 'application/pdf' },
    ]);
    expect(buyerView.rawOrders).toEqual([]);
    expect(buyerView.rawOrderItems).toEqual([]);
    expect(buyerView.rawPaymentAccounts).toEqual([]);
    expect(buyerView.rawPaymentAttempts).toEqual([]);
    expect(buyerView.rawEntitlements).toEqual([]);
    expect(buyerView.rawDownloadTokens).toEqual([]);
    expect(buyerView.rawProducts).toHaveLength(merchantView.products.items.length);

    // Published only, and no ids of any kind in the projection.
    expect(buyerView.list.items.map((p) => p.slug).sort()).toEqual(
      ['m2-widget-renamed', SEED.productSlug].sort(),
    );
    for (const item of buyerView.list.items) {
      expect(item).not.toHaveProperty('id');
      expect(item).not.toHaveProperty('storeId');
      expect(item).not.toHaveProperty('status');
    }
    expect(buyerView.bySlug).toMatchObject({ slug: 'm2-widget-renamed', currency: 'USD' });
    // Draft, archived and unknown are all the same answer, so existence does not leak.
    expect(buyerView.draftBySlug).toBeNull();
    expect(buyerView.unknownBySlug).toBeNull();
    // The cart quote never sees an unpublished line, and duplicates collapse.
    expect(buyerView.cart.map((p) => p.slug)).toEqual(['m2-widget-renamed']);

    // The storefront scope cannot write the tables it cannot read either (WITH CHECK).
    await expect(
      withPublicStoreScope(handle, A, (scope) =>
        scope.tx.insert(schema.productAssets).values({
          storeId: A,
          productId: widgetId,
          objectKey: 'smuggled/key',
          version: 99,
          fileName: 'smuggled.pdf',
        }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '42501');
    // ...and it is still pinned to one tenant: store B's catalogue is invisible from store A's.
    const crossTenant = await withPublicStoreScope(handle, A, (scope) =>
      publicCatalogRepository.listPublishedForCart(scope, ['m2-widget']),
    );
    expect(crossTenant).toEqual([]);

    // The single-product read carries `id` so the asset projection can be keyed on it - the same
    // server-side bridge `PublicStoreRow.id` is, and the DTO mapper must strip it just as hard.
    expect(buyerView.bySlug?.id).toMatch(/^[0-9a-f-]{36}$/);

    await expect(withPublicStoreScope(handle, 'demo-prints', async () => 1)).rejects.toThrow(
      /UUID/,
    );
  });

  it('M2 audit: store and product lifecycle changes land in audit_events (M1 open item 5)', async () => {
    const rows = await withStoreScope(handle, A, (scope) =>
      auditEventsRepository.listForStore(scope, { limit: 200 }),
    );
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['product.create', 'product.publish']));
    for (const row of rows) {
      expect(row.storeId).toBe(A);
      // resource_type is derived from the dotted verb, never passed by a route.
      expect(row.resourceType).toBe(row.action.split('.')[0]);
      // Redacted metadata only: nothing here is an address, a token or an object key.
      expect(JSON.stringify(row.metadata)).not.toMatch(/@|stores\//);
    }
    const publish = rows.find((r) => r.action === 'product.publish' && r.resourceId === widgetId);
    expect(publish?.metadata).toMatchObject({ from: 'draft', to: 'published' });
    expect(rows.find((r) => r.action === 'asset.verify')?.metadata).toMatchObject({
      version: 1,
      sizeBytes: '2048',
    });
    expect(rows.find((r) => r.action === 'asset.quarantine')?.metadata).toMatchObject({
      reason: 'signature_mismatch',
    });

    // Store lifecycle rows come from a USER scope, which the tenant policy alone would refuse.
    const alicesStore = await withUserScope(handle, ALICE, (scope) =>
      storesRepository.listForUser(scope),
    );
    const storeId = alicesStore[0]?.id ?? '';
    const storeAudit = await withServiceScope(handle, ({ tx }) =>
      tx
        .select()
        .from(schema.auditEvents)
        .where(sql`store_id = ${storeId} AND actor_id = ${ALICE}`)
        .orderBy(schema.auditEvents.createdAt),
    );
    expect(storeAudit.map((r) => r.action)).toEqual(
      expect.arrayContaining(['store.create', 'store.publish', 'store.archive']),
    );
    expect(storeAudit.every((r) => r.actorType === 'user' && r.actorId === ALICE)).toBe(true);

    // A user scope may only write an audit row for a store in one of its own organisations, and
    // only with itself as the actor: audit_events_org_member_insert, not the tenant policy.
    await expect(
      withUserScope(handle, USER2, (scope) =>
        auditEventsRepository.recordForUser(scope, {
          action: 'store.update',
          storeId,
          resourceId: storeId,
        }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '42501');
    // ...and a storefront scope cannot read the trail of the store it is browsing, because
    // audit_events_not_public_catalog removes the table from that transaction. Without it the
    // tenant policy alone (store_id = current store) would have handed a buyer the whole trail.
    expect(rows.length).toBeGreaterThan(0);
    const fromBuyer = await withPublicStoreScope(handle, A, (scope) =>
      scope.tx.select().from(schema.auditEvents),
    );
    expect(fromBuyer).toEqual([]);
  });

  /**
   * M2_DESIGN section 5.2.1. This test is deliberately LAST: it leaves a product published without
   * a verified asset (forced under the service role, see below), which no earlier test may observe.
   */
  it('M2 storefront: listPublishedAssetMetadata projects exactly three columns, in version order, for published + verified only', async () => {
    const product = await withStoreScope(handle, A, (scope) =>
      productsRepository.create(scope, {
        slug: 'm2-asset-metadata',
        title: 'Three files',
        priceMinor: 999n,
      }),
    );
    /** One upload intent, version allocated under the product's row lock as a route would. */
    const intent = (productId: string, fileName: string, contentType = 'application/pdf') =>
      withStoreScope(handle, A, async (scope) => {
        const version = await productAssetsRepository.nextVersion(scope, productId);
        if (version === null) throw new Error('product not visible');
        return productAssetsRepository.createPending(scope, {
          productId,
          objectKey: `stores/${A}/products/${productId}/assets/${randomUUID()}/v${version}/${fileName}`,
          version,
          fileName,
          contentType,
          intentExpiresAt: FAR_FUTURE,
        });
      });
    const one = await intent(product.id, 'one.pdf');
    const two = await intent(product.id, 'two.png', 'image/png');
    const three = await intent(product.id, 'three.pdf');
    const stillPending = await intent(product.id, 'pending.pdf');
    const doomed = await intent(product.id, 'bad.pdf');
    expect([one, two, three, stillPending, doomed].map((a) => a?.version)).toEqual([1, 2, 3, 4, 5]);

    // Verified OUT of version order on purpose: if the projection ever ordered by verified_at,
    // updated_at or physical row order instead of `version`, only this catches it.
    for (const [asset, sizeBytes] of [
      [three, 300n],
      [one, 100n],
      [two, 200n],
    ] as const) {
      await withStoreScope(handle, A, (scope) =>
        productAssetsRepository.markVerified(scope, asset?.id ?? '', {
          contentHash: SHA256_EMPTY,
          sizeBytes,
        }),
      );
    }
    await withStoreScope(handle, A, (scope) =>
      productAssetsRepository.markQuarantined(scope, doomed?.id ?? '', 'signature_mismatch'),
    );
    await withStoreScope(handle, A, (scope) =>
      productsRepository.transition(scope, product.id, 'published'),
    );

    const buyer = await withPublicStoreScope(handle, A, async (scope) => ({
      metadata: await publicCatalogRepository.listPublishedAssetMetadata(scope, product.id),
      // The restrictive policy is still in force in the very transaction that calls the function.
      rawAssets: await scope.tx.select().from(schema.productAssets),
    }));
    expect(buyer.rawAssets).toEqual([]);
    expect(buyer.metadata).toEqual([
      { fileName: 'one.pdf', sizeBytes: 100n, contentType: 'application/pdf' },
      { fileName: 'two.png', sizeBytes: 200n, contentType: 'image/png' },
      { fileName: 'three.pdf', sizeBytes: 300n, contentType: 'application/pdf' },
    ]);
    // Exactly three fields: no id, no version, no state, no hash and above all no object key.
    for (const row of buyer.metadata) {
      expect(Object.keys(row).sort()).toEqual(['contentType', 'fileName', 'sizeBytes']);
    }
    expect(JSON.stringify(buyer.metadata.map((r) => ({ ...r, sizeBytes: null })))).not.toMatch(
      /stores\/|[0-9a-f]{64}/,
    );
    // `size_bytes` is a bigint column: it must arrive as a bigint, not a driver string, or the DTO
    // mapper's `.toString()` would silently emit "[object Object]"-grade nonsense.
    expect(typeof buyer.metadata[0]?.sizeBytes).toBe('bigint');

    // Draft and archived both return nothing, exactly like the product itself does.
    for (const status of ['draft', 'archived'] as const) {
      await withStoreScope(handle, A, (scope) =>
        productsRepository.transition(scope, product.id, status),
      );
      expect(
        await withPublicStoreScope(handle, A, (scope) =>
          publicCatalogRepository.listPublishedAssetMetadata(scope, product.id),
        ),
        status,
      ).toEqual([]);
    }

    // A product whose only asset is pending, then quarantined. The publish guard refuses to
    // publish it at all - which is precisely why the function must not lean on that guard, so the
    // status is forced under the service role to build a state a bug elsewhere could produce.
    const unverified = await withStoreScope(handle, A, (scope) =>
      productsRepository.create(scope, {
        slug: 'm2-asset-metadata-unverified',
        title: 'Nothing verified',
        priceMinor: 1n,
      }),
    );
    const pendingOnly = await intent(unverified.id, 'untrusted.pdf');
    await expect(
      withStoreScope(handle, A, (scope) =>
        productsRepository.transition(scope, unverified.id, 'published'),
      ),
    ).rejects.toSatisfy(appError('UNPROCESSABLE', { reason: 'verified_asset_required' }));
    await withServiceScope(handle, ({ tx }) =>
      tx
        .update(schema.products)
        .set({ status: 'published' })
        .where(sql`id = ${unverified.id}`),
    );
    const askAgain = () =>
      withPublicStoreScope(handle, A, (scope) =>
        publicCatalogRepository.listPublishedAssetMetadata(scope, unverified.id),
      );
    expect(await askAgain()).toEqual([]);
    await withStoreScope(handle, A, (scope) =>
      productAssetsRepository.markQuarantined(scope, pendingOnly?.id ?? '', 'signature_mismatch'),
    );
    expect(await askAgain()).toEqual([]);

    // The tenant comes from the SCOPE, not from p_store_id: SECURITY DEFINER bypasses RLS, so
    // without the `store_id = veilcommerce_current_store_id()` predicate in the function body this
    // would be a cross-tenant read for anyone holding EXECUTE. Called directly, not through the
    // repository, because the repository can only ever pass `scope.storeId`.
    const askRaw = (storeId: string, productId: string) =>
      sql`SELECT file_name FROM veilcommerce_published_asset_metadata(${storeId}::uuid, ${productId}::uuid)`;
    const fromOwnStore = await withPublicStoreScope(handle, A, ({ tx }) =>
      tx.execute<{ file_name: string }>(askRaw(A, widgetId)),
    );
    expect(fromOwnStore.map((r) => r.file_name)).toEqual(['first.pdf']);
    const fromOtherStore = await withPublicStoreScope(handle, B, ({ tx }) =>
      tx.execute<{ file_name: string }>(askRaw(A, widgetId)),
    );
    expect(fromOtherStore).toEqual([]);
    // Unscoped, veilcommerce_current_store_id() is NULL and `store_id = NULL` is NULL, so the
    // function fails closed even for the table owner running it outside any scope helper.
    expect(await handle.db.execute<{ file_name: string }>(askRaw(A, widgetId))).toEqual([]);
  });
});
