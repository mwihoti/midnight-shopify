/**
 * Integration tests for the M5 credential-issuance queue processors (docs/M5_DESIGN.md §4)
 * against a real PostgreSQL AND a real `apps/privacy-issuer` Fastify instance, listening on a
 * real loopback port - the same cross-app harness shape `./delivery.integration.test.ts` already
 * uses for `@veilcommerce/api/server` (`buildIssuerApp` is exported the same way, from
 * `@veilcommerce/privacy-issuer/app`). The issuer runs its real `MidnightSimulationSigner`, which
 * runs the real compiled purchase-entitlement contract through compact-runtime - nothing here is
 * mocked except the network hop itself staying on loopback.
 *
 * A real `entitlements` row is required (the `privacy_credentials` table has a composite FK into
 * it), so seeding follows `./delivery.integration.test.ts`'s exact `seedPaidOrder` shape: a
 * merchant + store via `@veilcommerce/api/server`'s real HTTP routes, then a product/order/
 * fulfilment seeded directly through repositories.
 *
 * Proves:
 *   - `processIssueCredential` moves `unclaimed` -> `active`, with a real contract address/txId;
 *   - a retry after a SUCCEEDED issuance is a safe no-op (does not call the issuer again);
 *   - a crash between "issuer confirmed" and "DB write" is repaired by reconciliation, not a
 *     second `issue()` call - simulated by moving the row BACK to `issue_failed` after a real
 *     issuance and letting the processor rediscover the already-issued commitment;
 *   - `processRevokeCredential` moves `active` -> `revoked`, and a retry after success is a
 *     no-op;
 *   - revoking a non-`active` credential is refused.
 */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

import { buildServer, type ApiServer } from '@veilcommerce/api/server';
import { type ApiEnv, loadApiEnv } from '@veilcommerce/config';
import {
  createDb,
  type DbHandle,
  entitlementsRepository,
  fulfillmentRepository,
  ordersRepository,
  privacyCredentialsRepository,
  productAssetsRepository,
  productsRepository,
  runMigrations,
  withServiceScope,
  withStoreScope,
} from '@veilcommerce/db';
import { buildIssuerApp } from '@veilcommerce/privacy-issuer/app';
import { hmacHex, sealSecret } from '@veilcommerce/shared';
import { config as loadDotenv, parse as parseDotenv } from 'dotenv';
import postgres from 'postgres';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { IssuerClient } from '../issuer-client.js';
import {
  type CredentialIssuanceJobDeps,
  processIssueCredential,
  processRevokeCredential,
} from './credential-issuance.js';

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
    '[apps/worker credential-issuance.integration.test] DATABASE_URL points at a hosted Postgres; integration tests only run against the local Docker service.',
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
        ' @veilcommerce/worker credential-issuance integration tests SKIPPED: Postgres is not reachable.\n' +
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
    '[apps/worker credential-issuance.integration.test] CI is set but Postgres is not reachable; this suite must run in CI.',
  );
}

/** `apps/api/src/plugins/session.ts`'s `SESSION_COOKIE`; not re-exported from `@veilcommerce/api/server`. */
const HOLDER_PUBLIC_KEY = 'ab'.repeat(32);
const SESSION_COOKIE = 'vc_session';

const ORIGIN = 'http://localhost:3000';
const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_worker_credential_test_${suffix}`;
const PASSWORD = 'correct horse battery staple';
const INTERNAL_TOKEN = `test-internal-token-${suffix}-0123456789abcdef`;
const SECRET_ENCRYPTION_KEY = '0'.repeat(64);

function commitmentHex(label: string): string {
  return Buffer.from(label.padEnd(32, '0').slice(0, 32), 'utf8').toString('hex');
}

describe.skipIf(!available)(
  'M5 credential-issuance queue processors, real DB + real issuer app',
  () => {
    let admin: ReturnType<typeof postgres>;
    let handle: DbHandle;
    let testDbUrl: string;
    let apiApp: ApiServer;
    let issuerApp: Awaited<ReturnType<typeof buildIssuerApp>>;
    let issuerAddress: string;
    let deps: CredentialIssuanceJobDeps;
    let userId: string;
    let storeId: string;
    let productCounter = 0;

    beforeAll(async () => {
      admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
      await admin.unsafe(`CREATE DATABASE "${testDbName}"`);
      const url = new URL(adminUrl);
      url.pathname = `/${testDbName}`;
      testDbUrl = url.toString();
      handle = createDb(testDbUrl, { max: 3 });
      await runMigrations(handle);

      apiApp = await buildServer({
        env: testEnv({ DATABASE_URL: testDbUrl, APP_BASE_URL: ORIGIN, REDIS_URL: '' }),
        db: handle,
        rateLimit: { max: 10_000, timeWindow: '1 minute' },
      });
      await apiApp.ready();

      const registered = await apiApp.inject({
        method: 'POST',
        url: '/v1/auth/register',
        headers: { origin: ORIGIN },
        payload: {
          email: `merchant-${suffix}@example.com`,
          password: PASSWORD,
          orgName: 'Credential Org',
        },
      });
      expect(registered.statusCode, registered.body).toBe(201);
      const token =
        registered.cookies.find((cookie) => cookie.name === SESSION_COOKIE)?.value ?? '';
      userId = (registered.json() as { user: { id: string } }).user.id;

      const createdStore = await apiApp.inject({
        method: 'POST',
        url: '/v1/stores',
        headers: { origin: ORIGIN },
        cookies: { [SESSION_COOKIE]: token },
        payload: {
          name: `credential-shop-${suffix}`,
          slug: `credential-shop-${suffix}`,
          currency: 'USD',
        },
      });
      expect(createdStore.statusCode, createdStore.body).toBe(201);
      storeId = createdStore.json().id as string;

      issuerApp = await buildIssuerApp({
        logLevel: 'silent',
        networkId: 'undeployed',
        issuerSecretRef: `local-dev://credential-issuance-test-${suffix}`,
        internalToken: INTERNAL_TOKEN,
      });
      issuerAddress = await issuerApp.listen({ port: 0, host: '127.0.0.1' });
      const issuer = new IssuerClient({ baseUrl: issuerAddress, internalToken: INTERNAL_TOKEN });
      deps = { db: handle, issuer };
    }, 60_000);

    afterAll(async () => {
      await apiApp?.close();
      await issuerApp?.close();
      await handle?.close();
      if (admin) {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
        await admin.end({ timeout: 2 });
      }
    }, 60_000);

    /** One real `active` entitlement, via the same `fulfillOrder` path webhook ingress uses. */
    async function seedEntitlement(): Promise<string> {
      productCounter += 1;
      const label = `credential-${suffix}-${productCounter}`;
      const buyerEmail = `buyer-${label}@example.com`;

      const productId = await withStoreScope(handle, storeId, async (scope) => {
        const product = await productsRepository.create(
          scope,
          { slug: label, title: `Credential product ${productCounter}`, priceMinor: 1_000n },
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
          totalMinor: 1_000n,
          currency: 'USD',
          idempotencyKey: label,
          expiresAt: new Date(Date.now() + 60 * 60_000),
          items: [
            {
              productId,
              assetVersion: 1,
              quantity: 1,
              titleSnapshot: `Credential product ${productCounter}`,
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
      expect(entitlementIds).toHaveLength(1);
      return entitlementIds[0] ?? '';
    }

    /** A fresh `unclaimed` credential row with a unique commitment, bound to a real entitlement. */
    async function seedCredential(): Promise<{
      credentialId: string;
      entitlementId: string;
      commitment: string;
    }> {
      const entitlementId = await seedEntitlement();
      const commitment = commitmentHex(`${suffix}-${entitlementId}`);
      const { row } = await withServiceScope(handle, (scope) =>
        privacyCredentialsRepository.createForEntitlement(scope, storeId, entitlementId, {
          commitment,
          holderPublicKey: HOLDER_PUBLIC_KEY,
        }),
      );
      return { credentialId: row.id, entitlementId, commitment };
    }

    it('issues a fresh credential: unclaimed -> active, with a real contract address and txId', async () => {
      const { credentialId, entitlementId } = await seedCredential();

      await processIssueCredential(deps, {
        type: 'issue_credential',
        storeId,
        credentialId,
        entitlementId,
      });

      const row = await withServiceScope(handle, (scope) =>
        privacyCredentialsRepository.getById(scope, storeId, credentialId),
      );
      expect(row?.status).toBe('active');
      expect(row?.networkId).toBe('undeployed');
      expect(row?.contractAddress).toEqual(expect.any(String));
      expect(row?.issueTxRef).toContain(credentialId);
    });

    it('a retry after a succeeded issuance is a safe no-op', async () => {
      const { credentialId, entitlementId } = await seedCredential();
      const job = { type: 'issue_credential' as const, storeId, credentialId, entitlementId };

      await processIssueCredential(deps, job);
      const first = await withServiceScope(handle, (scope) =>
        privacyCredentialsRepository.getById(scope, storeId, credentialId),
      );

      await processIssueCredential(deps, job);
      const second = await withServiceScope(handle, (scope) =>
        privacyCredentialsRepository.getById(scope, storeId, credentialId),
      );

      expect(second?.status).toBe('active');
      expect(second?.issueTxRef).toBe(first?.issueTxRef);
    });

    it('reconciles a crash-between-confirm-and-write: issue_failed + already-issued-on-chain -> active, without a second issue() call', async () => {
      const { credentialId, entitlementId, commitment } = await seedCredential();

      // Issue for real once, directly against the issuer (simulating "the transaction landed").
      await deps.issuer.issue({ storeId, credentialId, commitment, issuanceId: credentialId });

      // ...but the local DB write never happened (process crashed first) - force it back to
      // issue_failed via the only legal path into that state (issuing -> issue_failed).
      await withServiceScope(handle, async (scope) => {
        await privacyCredentialsRepository.markIssuing(scope, storeId, credentialId);
        await privacyCredentialsRepository.markIssueFailed(scope, storeId, credentialId, {
          error: 'simulated crash before confirmation was recorded',
        });
      });

      await processIssueCredential(deps, {
        type: 'issue_credential',
        storeId,
        credentialId,
        entitlementId,
      });

      const row = await withServiceScope(handle, (scope) =>
        privacyCredentialsRepository.getById(scope, storeId, credentialId),
      );
      expect(row?.status).toBe('active');
    });

    it('revokes an active credential: active -> revoked, with a real revoke txId', async () => {
      const { credentialId, entitlementId } = await seedCredential();
      await processIssueCredential(deps, {
        type: 'issue_credential',
        storeId,
        credentialId,
        entitlementId,
      });

      await processRevokeCredential(deps, {
        type: 'revoke_credential',
        storeId,
        credentialId,
        reason: 'refund_confirmed',
      });

      const row = await withServiceScope(handle, (scope) =>
        privacyCredentialsRepository.getById(scope, storeId, credentialId),
      );
      expect(row?.status).toBe('revoked');
      expect(row?.revokeTxRef).toContain(credentialId);
    });

    it('a retry after a succeeded revocation is a safe no-op', async () => {
      const { credentialId, entitlementId } = await seedCredential();
      await processIssueCredential(deps, {
        type: 'issue_credential',
        storeId,
        credentialId,
        entitlementId,
      });
      const revokeJob = {
        type: 'revoke_credential' as const,
        storeId,
        credentialId,
        reason: 'refund_confirmed' as const,
      };
      await processRevokeCredential(deps, revokeJob);
      await expect(processRevokeCredential(deps, revokeJob)).resolves.toBeUndefined();

      const row = await withServiceScope(handle, (scope) =>
        privacyCredentialsRepository.getById(scope, storeId, credentialId),
      );
      expect(row?.status).toBe('revoked');
    });

    it('refuses to revoke a credential that was never issued', async () => {
      const { credentialId } = await seedCredential();
      await expect(
        processRevokeCredential(deps, {
          type: 'revoke_credential',
          storeId,
          credentialId,
          reason: 'refund_confirmed',
        }),
      ).rejects.toThrow(/not "active"/);
    });

    // -----------------------------------------------------------------------
    // THREAT_MODEL T7: alert on repeated signing failures. Two outage shapes: only the signing
    // endpoint broken (reconciliation still answers honestly, the DB `attempts` counter drives
    // the alert) and the whole issuer unreachable (every retry dies in the reconciliation probe,
    // so the alert keys on the job attempt instead - `issuerDown` below).
    // -----------------------------------------------------------------------

    /** The real issuer, except `path` answers 500 - a deterministic signing failure. */
    function issuerWithBroken(path: '/v1/issue' | '/v1/revoke'): IssuerClient {
      const fetchImpl: typeof fetch = async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith(path)) {
          return new Response(JSON.stringify({ error: 'injected signing failure' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          });
        }
        return fetch(input, init);
      };
      return new IssuerClient({ baseUrl: issuerAddress, internalToken: INTERNAL_TOKEN, fetchImpl });
    }

    /** An issuer whose every endpoint is down: the reconciliation probe itself fails. */
    function issuerDown(): IssuerClient {
      const fetchImpl: typeof fetch = async () =>
        new Response(JSON.stringify({ error: 'issuer unreachable' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      return new IssuerClient({ baseUrl: issuerAddress, internalToken: INTERNAL_TOKEN, fetchImpl });
    }

    /** Alert rows for one credential, straight from the table (platform rows have no store_id). */
    async function alertRows(
      action: string,
      credentialId: string,
    ): Promise<{ store_id: string | null; metadata: Record<string, unknown> }[]> {
      const client = postgres(testDbUrl, { max: 1, onnotice: () => {} });
      try {
        return await client`
          select store_id, metadata from audit_events
          where action = ${action} and resource_id = ${credentialId}
          order by created_at asc
        `;
      } finally {
        await client.end({ timeout: 1 });
      }
    }

    it('issue: the 3rd failed signing attempt appends a platform-level audit alert; the first two do not', async () => {
      const { credentialId, entitlementId } = await seedCredential();
      const logged: unknown[] = [];
      const logger = {
        error: (...args: unknown[]) => {
          logged.push(args);
        },
      } as unknown as NonNullable<CredentialIssuanceJobDeps['logger']>;
      const broken: CredentialIssuanceJobDeps = {
        db: handle,
        issuer: issuerWithBroken('/v1/issue'),
        logger,
      };
      const job = { type: 'issue_credential' as const, storeId, credentialId, entitlementId };

      for (let attempt = 1; attempt <= 2; attempt += 1) {
        await expect(processIssueCredential(broken, job)).rejects.toThrow();
        expect(
          await alertRows('credential.issue_signing_failures', credentialId),
          `no alert after attempt ${String(attempt)}`,
        ).toHaveLength(0);
      }
      expect(logged).toHaveLength(0);

      await expect(processIssueCredential(broken, job)).rejects.toThrow();
      const rows = await alertRows('credential.issue_signing_failures', credentialId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.store_id).toBeNull();
      expect(rows[0]?.metadata).toMatchObject({ storeId, attempts: 3, threshold: 3 });
      expect(logged).toHaveLength(1);

      const row = await withServiceScope(handle, (scope) =>
        privacyCredentialsRepository.getById(scope, storeId, credentialId),
      );
      expect(row?.status).toBe('issue_failed');
      expect(row?.attempts).toBe(3);

      // `>=`, not `===`: an outage persisting past the threshold keeps alerting on every failure.
      await expect(processIssueCredential(broken, job)).rejects.toThrow();
      const again = await alertRows('credential.issue_signing_failures', credentialId);
      expect(again).toHaveLength(2);
      expect(again[1]?.metadata).toMatchObject({ storeId, attempts: 4, threshold: 3 });
      expect(logged).toHaveLength(2);
    });

    it('issue: a fully unreachable issuer alerts on the job attempt number (the probe dies before the signing counter can move)', async () => {
      const { credentialId, entitlementId } = await seedCredential();
      const job = { type: 'issue_credential' as const, storeId, credentialId, entitlementId };
      // One real signing failure parks the row at issue_failed / attempts = 1.
      await expect(
        processIssueCredential({ db: handle, issuer: issuerWithBroken('/v1/issue') }, job),
      ).rejects.toThrow();

      // Every retry now dies in the reconciliation probe; below the threshold it stays silent.
      const dead: CredentialIssuanceJobDeps = { db: handle, issuer: issuerDown() };
      await expect(processIssueCredential(dead, job, 2)).rejects.toThrow();
      expect(await alertRows('credential.issue_signing_failures', credentialId)).toHaveLength(0);

      await expect(processIssueCredential(dead, job, 3)).rejects.toThrow();
      const rows = await alertRows('credential.issue_signing_failures', credentialId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.store_id).toBeNull();
      expect(rows[0]?.metadata).toMatchObject({ storeId, attempts: 3, threshold: 3 });

      // The DB counter never moved past the first failure - why the probe alert path exists.
      const row = await withServiceScope(handle, (scope) =>
        privacyCredentialsRepository.getById(scope, storeId, credentialId),
      );
      expect(row?.attempts).toBe(1);
      expect(row?.status).toBe('issue_failed');
    });

    it('revoke: every failed signing attempt is alerted (no DB counter exists for revoke)', async () => {
      const { credentialId, entitlementId } = await seedCredential();
      await processIssueCredential(deps, {
        type: 'issue_credential',
        storeId,
        credentialId,
        entitlementId,
      });

      const broken: CredentialIssuanceJobDeps = {
        db: handle,
        issuer: issuerWithBroken('/v1/revoke'),
      };
      await expect(
        processRevokeCredential(broken, {
          type: 'revoke_credential',
          storeId,
          credentialId,
          reason: 'refund_confirmed',
        }),
      ).rejects.toThrow();

      const rows = await alertRows('credential.revoke_signing_failure', credentialId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.metadata).toMatchObject({ storeId });

      // A second failure alerts again (every one, no threshold)...
      await expect(
        processRevokeCredential(broken, {
          type: 'revoke_credential',
          storeId,
          credentialId,
          reason: 'refund_confirmed',
        }),
      ).rejects.toThrow();
      // ...and so does a fully unreachable issuer, where the reconciliation probe itself dies
      // before `revoke()` is ever called.
      await expect(
        processRevokeCredential(
          { db: handle, issuer: issuerDown() },
          { type: 'revoke_credential', storeId, credentialId, reason: 'refund_confirmed' },
        ),
      ).rejects.toThrow();
      expect(await alertRows('credential.revoke_signing_failure', credentialId)).toHaveLength(3);

      // The credential is still active (the revoke never landed); the real issuer can finish it.
      await processRevokeCredential(deps, {
        type: 'revoke_credential',
        storeId,
        credentialId,
        reason: 'refund_confirmed',
      });
      const row = await withServiceScope(handle, (scope) =>
        privacyCredentialsRepository.getById(scope, storeId, credentialId),
      );
      expect(row?.status).toBe('revoked');
    });
  },
);
