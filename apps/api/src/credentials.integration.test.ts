/**
 * Integration tests for the M5 credential routes (docs/M5_DESIGN.md §5-§6) against a real PostgreSQL,
 * using the same harness as `checkout.integration.test.ts`: register a merchant, create/publish a store
 * and product, check out and settle through the real `fake` webhook pipeline to get a real `fulfilled`
 * order with a real `active` entitlement.
 *
 * The chain is stubbed at `@veilcommerce/midnight/chain-read` (`isProofFulfilled`): the indexer read is
 * exercised by packages/midnight's own integration test against the devnet, not here.
 *
 * Proved here:
 *   - a claim signed by the holder creates the credential and enqueues exactly one issue_credential job;
 *   - the same claim repeated is idempotent; a different commitment or holder key is 409 CONFLICT;
 *   - a signature that does not verify is 400 and writes nothing;
 *   - an entitlement from another order, a revoked entitlement, an unknown store, and an unknown
 *     challenge all answer the same 404;
 *   - a challenge exists only for an active credential, settles to verified from the contract's
 *     fulfilled record, expires after its deadline, and never moves out of a terminal state;
 *   - an indexer failure leaves the challenge untouched and answers 503.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import {
  createDb,
  type DbHandle,
  credentialChallenges,
  credentialClaimChallenges,
  entitlements,
  entitlementsRepository,
  ordersRepository,
  outboxJobs,
  privacyCredentialsRepository,
  productAssetsRepository,
  runMigrations,
  withServiceScope,
  withStoreScope,
} from '@veilcommerce/db';
import {
  entitlementIdBytes,
  hexToBytes,
  holderPublicKeyHex,
  proofRecordFor,
  signClaim,
  storeScope,
} from '@veilcommerce/midnight/credential';
import { signFakeWebhookPayload } from '@veilcommerce/payments';
import { config as loadDotenv } from 'dotenv';
import { and, eq } from 'drizzle-orm';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const chain = vi.hoisted(() => ({ isProofFulfilled: vi.fn(async () => false) }));
vi.mock('@veilcommerce/midnight/chain-read', () => chain);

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
    '[apps/api credentials.integration.test] DATABASE_URL points at a hosted Postgres; the API integration tests only run against the local Docker service.',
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
        ' @veilcommerce/api M5 credential-claim integration tests SKIPPED: Postgres is not reachable.\n' +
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
    '[apps/api credentials.integration.test] CI is set but Postgres is not reachable; this suite must run in CI.',
  );
}

const ORIGIN = 'http://localhost:3000';
const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_api_credentials_test_${suffix}`;
const PASSWORD = 'correct horse battery staple';
const MERCHANT_IP = '203.0.113.33';
const CONTRACT_ADDRESS = '11'.repeat(32);

interface CallOptions {
  token?: string | undefined;
  payload?: unknown;
  headers?: Record<string, string> | undefined;
  remoteAddress?: string | undefined;
  withOrigin?: boolean;
}

describe.skipIf(!available)('M5 credential-claim route against real Postgres', () => {
  let admin: ReturnType<typeof postgres>;
  let handle: DbHandle;
  let testDbUrl: string;
  let app: ApiServer;
  let token: string;
  let webhookSecret: string;
  let shopId: string;
  const shopSlug = `credential-shop-${suffix}`;
  let widgetId: string;
  const widgetSlug = `credential-widget-${suffix}`;
  let orderCounter = 0;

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

  async function createProduct(storeId: string, slug: string, priceMinor: string): Promise<string> {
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

  /** Checks out and settles via a matching webhook. Returns the order id and its entitlement id. */
  async function seedActiveEntitlement(): Promise<{ orderId: string; entitlementId: string }> {
    const created = await checkout(checkoutBody());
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

    const entitlementId = await withServiceScope(handle, async (scope) => {
      const items = await ordersRepository.getItemsForOrder(scope, order.id, shopId);
      const rows = await entitlementsRepository.listByOrderItemIds(
        scope,
        shopId,
        items.map((item) => item.id),
      );
      return rows[0]?.id ?? '';
    });
    expect(entitlementId).not.toBe('');
    return { orderId: order.id, entitlementId };
  }

  function claim(
    orderId: string,
    entitlementId: string,
    body: Record<string, unknown>,
  ): Promise<LightMyRequestResponse> {
    return call(
      'POST',
      `/v1/public/stores/${shopSlug}/orders/${orderId}/entitlements/${entitlementId}/credential-claim`,
      { payload: body },
    );
  }

  function descriptor(orderId: string, entitlementId: string): Promise<LightMyRequestResponse> {
    return call(
      'GET',
      `/v1/public/stores/${shopSlug}/orders/${orderId}/entitlements/${entitlementId}/credential`,
    );
  }

  function createChallenge(
    orderId: string,
    entitlementId: string,
  ): Promise<LightMyRequestResponse> {
    return call(
      'POST',
      `/v1/public/stores/${shopSlug}/orders/${orderId}/entitlements/${entitlementId}/credential-challenges`,
    );
  }

  function challengeStatus(
    orderId: string,
    entitlementId: string,
    challengeId: string,
  ): Promise<LightMyRequestResponse> {
    return call(
      'GET',
      `/v1/public/stores/${shopSlug}/orders/${orderId}/entitlements/${entitlementId}/credential-challenges/${challengeId}`,
    );
  }

  function randomCommitment(): string {
    return randomBytes(32).toString('hex');
  }

  /** A fresh claim nonce from the real route (T11); the claim signature must cover it. */
  async function claimChallengeFor(orderId: string, entitlementId: string): Promise<string> {
    const response = await call(
      'POST',
      `/v1/public/stores/${shopSlug}/orders/${orderId}/entitlements/${entitlementId}/credential-claim-challenges`,
    );
    expect(response.statusCode, response.body).toBe(201);
    return response.json().challenge as string;
  }

  async function signedClaim(
    orderId: string,
    entitlementId: string,
    opts: { holderSecret?: Uint8Array; challenge?: string } = {},
  ) {
    const holderSecret = opts.holderSecret ?? randomBytes(32);
    const commitment = randomCommitment();
    const challenge = opts.challenge ?? (await claimChallengeFor(orderId, entitlementId));
    return {
      commitment,
      holderPublicKey: holderPublicKeyHex(holderSecret),
      signature: signClaim(holderSecret, entitlementId, commitment, challenge),
      challenge,
    };
  }

  const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

  async function outboxCountFor(credentialId: string): Promise<number> {
    const rows = await withServiceScope(handle, (scope) =>
      scope.tx
        .select()
        .from(outboxJobs)
        .where(
          and(
            eq(outboxJobs.type, 'issue_credential'),
            eq(outboxJobs.dedupeKey, `issue_credential/${credentialId}`),
          ),
        ),
    );
    return rows.length;
  }

  async function credentialRow(entitlementId: string) {
    return withServiceScope(handle, (scope) =>
      privacyCredentialsRepository.getByEntitlementId(scope, shopId, entitlementId),
    );
  }

  /** Walks the guarded transitions the worker drives: unclaimed -> issuing -> active. */
  async function activateCredential(entitlementId: string): Promise<void> {
    await withServiceScope(handle, async (scope) => {
      const row = await privacyCredentialsRepository.getByEntitlementId(
        scope,
        shopId,
        entitlementId,
      );
      if (!row) throw new Error('test setup: no credential to activate');
      await privacyCredentialsRepository.markIssuing(scope, shopId, row.id);
      const active = await privacyCredentialsRepository.markActive(scope, shopId, row.id, {
        contractAddress: CONTRACT_ADDRESS,
        networkId: 'undeployed',
        issueTxRef: 'test-issue-tx',
        issuedAt: new Date(),
      });
      if (!active) throw new Error('test setup: markActive matched no row');
    });
  }

  async function challengeRow(challengeId: string) {
    return withServiceScope(handle, async (scope) => {
      const rows = await scope.tx
        .select()
        .from(credentialChallenges)
        .where(eq(credentialChallenges.id, challengeId))
        .limit(1);
      return rows[0] ?? null;
    });
  }

  async function setDeadline(challengeId: string, deadline: Date): Promise<void> {
    await withServiceScope(handle, (scope) =>
      scope.tx
        .update(credentialChallenges)
        .set({ deadline })
        .where(eq(credentialChallenges.id, challengeId)),
    );
  }

  /** A real active entitlement with a holder-signed claim and an issued challenge. */
  async function issuedChallenge() {
    const { orderId, entitlementId } = await seedActiveEntitlement();
    const claimed = await claim(orderId, entitlementId, await signedClaim(orderId, entitlementId));
    expect(claimed.statusCode, claimed.body).toBe(200);
    await activateCredential(entitlementId);
    const created = await createChallenge(orderId, entitlementId);
    expect(created.statusCode, created.body).toBe(201);
    return { orderId, entitlementId, challengeId: created.json().challengeId as string };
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
      env: testEnv({
        DATABASE_URL: testDbUrl,
        APP_BASE_URL: ORIGIN,
        REDIS_URL: '',
        MIDNIGHT_CONTRACT_ADDRESS: CONTRACT_ADDRESS,
      }),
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
        orgName: 'Credential Org',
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

  beforeEach(() => {
    chain.isProofFulfilled.mockReset();
    chain.isProofFulfilled.mockResolvedValue(false);
  });

  describe('credential claim', () => {
    it('claims a credential with a holder signature and enqueues one issue_credential job', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      const body = await signedClaim(orderId, entitlementId);

      const response = await claim(orderId, entitlementId, body);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        entitlementId,
        status: 'unclaimed',
        commitment: body.commitment,
      });
      expect(await outboxCountFor(response.json().id)).toBe(1);
    });

    it('repeating the claim with a fresh challenge returns the same row and queues no second job', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      const holderSecret = randomBytes(32);
      const body = await signedClaim(orderId, entitlementId, { holderSecret });
      const first = await claim(orderId, entitlementId, body);
      expect(first.statusCode, first.body).toBe(200);

      // The retry signs over a NEW nonce (the first was spent); same holder key, same row. The
      // commitment is randomised by signedClaim, so pin it to the stored one for idempotence.
      const retryChallenge = await claimChallengeFor(orderId, entitlementId);
      const second = await claim(orderId, entitlementId, {
        commitment: body.commitment,
        holderPublicKey: body.holderPublicKey,
        signature: signClaim(holderSecret, entitlementId, body.commitment, retryChallenge),
        challenge: retryChallenge,
      });
      expect(second.statusCode, second.body).toBe(200);

      expect(second.json()).toEqual(first.json());
      expect(await outboxCountFor(first.json().id)).toBe(1);
    });

    it('a claim challenge is single-use: replaying the exact same claim body is a 400 (T11)', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      const body = await signedClaim(orderId, entitlementId);
      expect((await claim(orderId, entitlementId, body)).statusCode).toBe(200);

      const replay = await claim(orderId, entitlementId, body);
      expect(replay.statusCode, replay.body).toBe(400);
      expect(replay.json().error.message).toBe('invalid or expired claim challenge');
    });

    it('rejects an unknown challenge, a missing one and an expired one with the same 400 (T11)', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();

      // Unknown nonce (never issued): the signature is valid for it, the server never issued it.
      const unknown = await signedClaim(orderId, entitlementId, {
        challenge: randomBytes(32).toString('hex'),
      });
      const unknownResponse = await claim(orderId, entitlementId, unknown);
      expect(unknownResponse.statusCode, unknownResponse.body).toBe(400);
      expect(unknownResponse.json().error.message).toBe('invalid or expired claim challenge');

      // Missing challenge field: refused by the schema before anything runs.
      const good = await signedClaim(orderId, entitlementId);
      const { challenge: _dropped, ...withoutChallenge } = good;
      expect((await claim(orderId, entitlementId, withoutChallenge)).statusCode).toBe(400);

      // Expired nonce: issued for real, then its deadline is moved into the past.
      const expiring = await signedClaim(orderId, entitlementId);
      await withServiceScope(handle, (scope) =>
        scope.tx
          .update(credentialClaimChallenges)
          .set({ deadline: new Date(Date.now() - 1000) })
          .where(eq(credentialClaimChallenges.challenge, expiring.challenge)),
      );
      const expired = await claim(orderId, entitlementId, expiring);
      expect(expired.statusCode, expired.body).toBe(400);
      expect(expired.json().error.message).toBe('invalid or expired claim challenge');
      expect(await credentialRow(entitlementId)).toBeNull();
    });

    it('issues a claim challenge only for a real entitlement (404 otherwise)', async () => {
      const { orderId } = await seedActiveEntitlement();
      const foreign = await call(
        'POST',
        `/v1/public/stores/${shopSlug}/orders/${orderId}/entitlements/${randomUUID()}/credential-claim-challenges`,
      );
      expect(foreign.statusCode).toBe(404);
    });

    it("minting a new claim challenge purges the entitlement's spent and expired nonces", async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      const nonces = () =>
        withServiceScope(handle, (scope) =>
          scope.tx
            .select({ challenge: credentialClaimChallenges.challenge })
            .from(credentialClaimChallenges)
            .where(eq(credentialClaimChallenges.entitlementId, entitlementId)),
        );

      // One expired nonce and one spent nonce (the successful claim consumes it). The first
      // nonce is expired only AFTER the second mint, because every mint purges - which is also
      // why both rows are still here when nothing has minted since.
      const expired = await claimChallengeFor(orderId, entitlementId);
      const body = await signedClaim(orderId, entitlementId);
      await withServiceScope(handle, (scope) =>
        scope.tx
          .update(credentialClaimChallenges)
          .set({ deadline: new Date(Date.now() - 1000) })
          .where(eq(credentialClaimChallenges.challenge, expired)),
      );
      expect((await claim(orderId, entitlementId, body)).statusCode).toBe(200);
      expect(await nonces()).toHaveLength(2);

      // ...both deleted by the next mint, which leaves only itself: the table cannot grow
      // past the nonces live within one TTL window per entitlement (no cleanup job exists).
      const fresh = await claimChallengeFor(orderId, entitlementId);
      expect((await nonces()).map((r) => r.challenge)).toEqual([fresh]);
    });

    it('two racing claims over one nonce: exactly one wins, the loser gets the uniform 400 (T11)', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      const body = await signedClaim(orderId, entitlementId);
      // Same body injected twice concurrently: the guarded UPDATE (consumed_at IS NULL) lets
      // exactly one transaction spend the nonce; the other blocks on the row lock, re-evaluates
      // after commit, matches nothing and answers the uniform 400.
      const [a, b] = await Promise.all([
        claim(orderId, entitlementId, body),
        claim(orderId, entitlementId, body),
      ]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 400]);
      const loser = a.statusCode === 400 ? a : b;
      expect(loser.json().error.message).toBe('invalid or expired claim challenge');
      expect(await credentialRow(entitlementId)).not.toBeNull();
    });

    it('a different commitment or a different holder key is a 409 and leaves the first claim alone', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      const first = await signedClaim(orderId, entitlementId);
      expect((await claim(orderId, entitlementId, first)).statusCode).toBe(200);

      const otherCommitment = await signedClaim(orderId, entitlementId);
      const differentCommitment = await claim(orderId, entitlementId, otherCommitment);
      expect(differentCommitment.statusCode, differentCommitment.body).toBe(409);

      const otherSecret = randomBytes(32);
      const otherChallenge = await claimChallengeFor(orderId, entitlementId);
      const otherKey = {
        commitment: first.commitment,
        holderPublicKey: holderPublicKeyHex(otherSecret),
        signature: signClaim(otherSecret, entitlementId, first.commitment, otherChallenge),
        challenge: otherChallenge,
      };
      const differentKey = await claim(orderId, entitlementId, otherKey);
      expect(differentKey.statusCode, differentKey.body).toBe(409);

      const row = await credentialRow(entitlementId);
      expect(row).toMatchObject({
        commitment: first.commitment,
        holderPublicKey: first.holderPublicKey,
      });
    });

    it('rejects a signature that does not verify with 400 and writes nothing', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      const good = await signedClaim(orderId, entitlementId);
      const impostor = await signedClaim(orderId, entitlementId);
      const response = await claim(orderId, entitlementId, {
        ...good,
        signature: impostor.signature,
      });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().error.message).toBe('invalid holder signature');
      expect(await credentialRow(entitlementId)).toBeNull();
    });

    it('rejects malformed key or signature fields with 400 before anything is written', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      const good = await signedClaim(orderId, entitlementId);
      const badKey = await claim(orderId, entitlementId, { ...good, holderPublicKey: 'not-hex' });
      expect(badKey.statusCode).toBe(400);
      const badSignature = await claim(orderId, entitlementId, { ...good, signature: 'ab' });
      expect(badSignature.statusCode).toBe(400);
      expect(await credentialRow(entitlementId)).toBeNull();
    });

    it('answers 404 for an entitlement that belongs to a different order', async () => {
      const seeded1 = await seedActiveEntitlement();
      const seeded2 = await seedActiveEntitlement();

      const response = await claim(
        seeded1.orderId,
        seeded2.entitlementId,
        await signedClaim(seeded2.orderId, seeded2.entitlementId),
      );
      expect(response.statusCode).toBe(404);
    });

    it('answers 404 for a revoked entitlement', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      // The claim body (and its challenge) is prepared while the entitlement is still active;
      // the revocation lands between the challenge and the claim.
      const body = await signedClaim(orderId, entitlementId);
      // No route revokes a single entitlement directly; write the state change the same way
      // `entitlementsRepository.revokeForOrderItems` does, just scoped to this one row.
      await withServiceScope(handle, (scope) =>
        scope.tx
          .update(entitlements)
          .set({ state: 'revoked', revokedAt: new Date(), revokedReason: 'test revocation' })
          .where(eq(entitlements.id, entitlementId)),
      );

      const response = await claim(orderId, entitlementId, body);
      expect(response.statusCode).toBe(404);
    });

    it('answers the same 404 for an unknown store', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      const response = await call(
        'GET',
        `/v1/public/stores/no-such-shop-${suffix}/orders/${orderId}/entitlements/${entitlementId}/credential`,
      );
      expect(response.statusCode).toBe(404);
    });
  });

  describe('credential descriptor', () => {
    it('describes the scope and state before the claim and reports the claim after it', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();

      const before = await descriptor(orderId, entitlementId);
      expect(before.statusCode, before.body).toBe(200);
      expect(before.json()).toEqual({
        entitlementId,
        scopeHex: hex(storeScope(shopId)),
        networkId: 'undeployed',
        contractAddress: CONTRACT_ADDRESS,
        claimed: false,
        credentialStatus: null,
        commitment: null,
      });

      const claimed = await claim(
        orderId,
        entitlementId,
        await signedClaim(orderId, entitlementId),
      );
      expect(claimed.statusCode).toBe(200);
      const after = await descriptor(orderId, entitlementId);
      // The claimed commitment (public on-chain calldata) is exposed so the island's
      // restore-from-wallet path can check a re-derived opening against it.
      expect(after.json()).toMatchObject({
        claimed: true,
        credentialStatus: 'unclaimed',
        commitment: (claimed.json() as { commitment: string }).commitment,
      });
    });
  });

  describe('credential challenges', () => {
    it('creates a challenge only for an active credential, bound to this store scope and entitlement', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      expect((await createChallenge(orderId, entitlementId)).statusCode).toBe(404);

      expect(
        (await claim(orderId, entitlementId, await signedClaim(orderId, entitlementId))).statusCode,
      ).toBe(200);
      expect((await createChallenge(orderId, entitlementId)).statusCode).toBe(404);

      await activateCredential(entitlementId);
      const created = await createChallenge(orderId, entitlementId);
      expect(created.statusCode, created.body).toBe(201);
      const body = created.json();
      expect(body).toMatchObject({
        epoch: '1',
        contractAddress: CONTRACT_ADDRESS,
        networkId: 'undeployed',
        scopeHex: hex(storeScope(shopId)),
        entitlementIdHex: hex(entitlementIdBytes(entitlementId)),
      });
      expect(body.challenge).toMatch(/^[0-9a-f]{64}$/);
      expect(body.proofRecordHex).toBe(
        hex(
          proofRecordFor(
            hexToBytes(body.challenge),
            storeScope(shopId),
            entitlementIdBytes(entitlementId),
          ),
        ),
      );
      expect(body.deadline).toBeGreaterThan(Date.now() / 1000);
    });

    it('settles an issued challenge to verified from the contract record, and never moves it again', async () => {
      const { orderId, entitlementId, challengeId } = await issuedChallenge();
      chain.isProofFulfilled.mockResolvedValueOnce(true);

      const verified = await challengeStatus(orderId, entitlementId, challengeId);
      expect(verified.statusCode, verified.body).toBe(200);
      expect(verified.json()).toMatchObject({ challengeId, status: 'verified' });
      expect(verified.json().verifiedAt).not.toBeNull();

      await setDeadline(challengeId, new Date(Date.now() - 60_000));
      const again = await challengeStatus(orderId, entitlementId, challengeId);
      expect(again.json().status).toBe('verified');
      expect(chain.isProofFulfilled).toHaveBeenCalledTimes(1);
    });

    it('expires an issued challenge after its deadline and cannot verify it afterwards', async () => {
      const { orderId, entitlementId, challengeId } = await issuedChallenge();
      await setDeadline(challengeId, new Date(Date.now() - 1_000));
      chain.isProofFulfilled.mockResolvedValueOnce(false);

      const expired = await challengeStatus(orderId, entitlementId, challengeId);
      expect(expired.json()).toMatchObject({ status: 'expired', verifiedAt: null });

      chain.isProofFulfilled.mockResolvedValueOnce(true);
      const later = await challengeStatus(orderId, entitlementId, challengeId);
      expect(later.json().status).toBe('expired');
    });

    it('verifies a proof the contract accepted before the deadline even when it is read after it', async () => {
      const { orderId, entitlementId, challengeId } = await issuedChallenge();
      await setDeadline(challengeId, new Date(Date.now() - 1_000));
      chain.isProofFulfilled.mockResolvedValueOnce(true);

      const response = await challengeStatus(orderId, entitlementId, challengeId);
      expect(response.json().status).toBe('verified');
    });

    it('answers 503 and leaves the challenge issued when the indexer cannot be read', async () => {
      const { orderId, entitlementId, challengeId } = await issuedChallenge();
      chain.isProofFulfilled.mockRejectedValueOnce(new Error('indexer down'));

      const response = await challengeStatus(orderId, entitlementId, challengeId);
      expect(response.statusCode).toBe(503);
      expect((await challengeRow(challengeId))?.status).toBe('issued');
    });

    it("answers the same 404 for an unknown challenge or another entitlement's challenge", async () => {
      const issued = await issuedChallenge();
      const other = await seedActiveEntitlement();

      const foreign = await challengeStatus(other.orderId, other.entitlementId, issued.challengeId);
      expect(foreign.statusCode).toBe(404);
      const unknown = await challengeStatus(issued.orderId, issued.entitlementId, randomUUID());
      expect(unknown.statusCode).toBe(404);
    });

    it('answers 503 and creates no challenge when no contract is deployed', async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      expect(
        (await claim(orderId, entitlementId, await signedClaim(orderId, entitlementId))).statusCode,
      ).toBe(200);
      await activateCredential(entitlementId);

      const env = app.env as { MIDNIGHT_CONTRACT_ADDRESS?: string | undefined };
      const saved = env.MIDNIGHT_CONTRACT_ADDRESS;
      env.MIDNIGHT_CONTRACT_ADDRESS = undefined;
      try {
        const response = await createChallenge(orderId, entitlementId);
        expect(response.statusCode, response.body).toBe(503);
      } finally {
        env.MIDNIGHT_CONTRACT_ADDRESS = saved;
      }
      const credential = await credentialRow(entitlementId);
      const rows = await withServiceScope(handle, (scope) =>
        scope.tx
          .select()
          .from(credentialChallenges)
          .where(eq(credentialChallenges.credentialId, credential?.id ?? '')),
      );
      expect(rows).toEqual([]);
    });
  });

  describe('credential challenge row-level security', () => {
    it("keeps one store's challenges invisible to another store's scope", async () => {
      const { challengeId } = await issuedChallenge();
      const otherStoreId = await createStore(`credential-other-${suffix}`, 'USD');
      const select = (storeId: string) =>
        withStoreScope(handle, storeId, (scope) =>
          scope.tx
            .select()
            .from(credentialChallenges)
            .where(eq(credentialChallenges.id, challengeId)),
        );

      expect(await select(otherStoreId)).toEqual([]);
      expect(await select(shopId)).toHaveLength(1);
    });

    it("keeps one store's claim challenges invisible to another store's scope (T11)", async () => {
      const { orderId, entitlementId } = await seedActiveEntitlement();
      const challenge = await claimChallengeFor(orderId, entitlementId);
      const otherStoreId = await createStore(`claim-other-${suffix}`, 'USD');
      const select = (storeId: string) =>
        withStoreScope(handle, storeId, (scope) =>
          scope.tx
            .select()
            .from(credentialClaimChallenges)
            .where(eq(credentialClaimChallenges.challenge, challenge)),
        );

      expect(await select(otherStoreId)).toEqual([]);
      expect(await select(shopId)).toHaveLength(1);
    });
  });
});
