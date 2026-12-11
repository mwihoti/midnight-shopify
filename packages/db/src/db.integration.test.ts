/**
 * Integration tests against a real Postgres (infra/docker-compose.yml, service `postgres`).
 *
 * A throw-away database is created for the run, migrated from scratch, seeded twice, probed for
 * constraints and RLS, then dropped. DATABASE_URL comes from the shell, then the repo-root `.env`
 * (`loadDatabaseUrl`). Skips loudly when Postgres is unreachable on a developer machine and FAILS
 * when CI=true: CI provides the service, so a skip there is a configuration bug.
 */
import { randomBytes } from 'node:crypto';

import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  APP_ROLE,
  createDb,
  type DbHandle,
  type Tx,
  withPublicScope,
  withServiceScope,
  withStoreScope,
  withUserScope,
} from './client.js';
import { loadDatabaseUrl } from './env.js';
import { RLS_TABLES, TABLE_NAMES } from './index.js';
import { runMigrations } from './migrator.js';
import { productsRepository } from './repositories/products.js';
import { storesRepository } from './repositories/stores.js';
import * as schema from './schema/index.js';
import { runSeed, SEED, SEED_UUIDS } from './seeding.js';

const adminUrl = loadDatabaseUrl({ allowDefault: true });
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

describe.skipIf(!available)('@veilcommerce/db against real Postgres', () => {
  let admin: ReturnType<typeof postgres>;
  let handle: DbHandle;

  beforeAll(async () => {
    admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`CREATE DATABASE "${testDbName}"`);
    const url = new URL(adminUrl);
    url.pathname = `/${testDbName}`;
    handle = createDb(url.toString(), { max: 3 });
  });

  afterAll(async () => {
    await handle?.close();
    if (admin) {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
      await admin.end({ timeout: 2 });
    }
  });

  it('applies every migration from scratch and creates the plan s4 tables', async () => {
    const result = await runMigrations(handle);
    expect(result.applied).toBe(5);

    const rows = await handle.db.execute<{ table_name: string }>(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`,
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual([...TABLE_NAMES].sort());
  });

  it('is idempotent: re-running migrations is a no-op', async () => {
    const result = await runMigrations(handle);
    expect(result.applied).toBe(5);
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
    expect(seenFromA.products.map((p) => p.slug)).toEqual([SEED.productSlug]);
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
});
