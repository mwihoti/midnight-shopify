/**
 * M5 end-to-end lifecycle on the local `undeployed` devnet (node, indexer, proof server). Nothing
 * here is mocked: the API, the worker's processors, the privacy issuer's chain signer and the holder's
 * proof all run in this process, and every chain step is a real transaction.
 *
 *   claim (API, signed by the holder) -> issue (worker processor -> issuer -> chain)
 *   -> challenge (API) -> prove (holder, on chain) -> verified (API, read back from the indexer)
 *   -> replay rejected (chain) -> revoke (worker processor) -> prove after revoke rejected (chain)
 *
 * Gated by MIDNIGHT_INTEGRATION=1 and needs the devnet up:
 *   pnpm --filter @veilcommerce/contracts-purchase-entitlement run env:up
 *   MIDNIGHT_INTEGRATION=1 pnpm --filter @veilcommerce/worker exec vitest run src/jobs/credential-lifecycle
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { buildServer, type ApiServer } from '@veilcommerce/api/server';
import { loadApiEnv, type ApiEnv } from '@veilcommerce/config';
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
import {
  bytesToHex,
  commitmentFor,
  entitlementIdBytes,
  hexToBytes,
  holderPublicKeyHex,
  proofRecordFor,
  signClaim,
  storeScope,
} from '@veilcommerce/midnight/credential';
import {
  buildChainProviders,
  buildSeedWallet,
  GENESIS_DEV_SEED,
  isProofFulfilled,
  PurchaseEntitlementIssuerChain,
  proveEntitlementOnChain,
  type SeedWallet,
} from '@veilcommerce/midnight/chain';
import { endpointsFromEnv, type MidnightEndpoints } from '@veilcommerce/midnight';
import { buildIssuerApp } from '@veilcommerce/privacy-issuer/app';
import { resolveIssuerSecretKey } from '@veilcommerce/privacy-issuer/secret-resolver';
import { hmacHex, sealSecret } from '@veilcommerce/shared';
import { config as loadDotenv, parse as parseDotenv } from 'dotenv';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { IssuerClient } from '../issuer-client.js';
import {
  processIssueCredential,
  processRevokeCredential,
  type CredentialIssuanceJobDeps,
} from './credential-issuance.js';

loadDotenv({ path: resolve(import.meta.dirname, '../../../../.env'), quiet: true });

const enabled = process.env['MIDNIGHT_INTEGRATION'] === '1';

const DEFAULT_LOCAL_DATABASE_URL =
  'postgres://veilcommerce:veilcommerce@localhost:5432/veilcommerce';
const adminUrl =
  process.env.DATABASE_URL && process.env.DATABASE_URL.length > 0
    ? process.env.DATABASE_URL
    : DEFAULT_LOCAL_DATABASE_URL;

if (/neon\.tech|vercel|supabase\.co/i.test(adminUrl)) {
  throw new Error(
    'credential lifecycle test refuses a hosted Postgres; use the local Docker service',
  );
}

async function postgresReachable(url: string): Promise<boolean> {
  const client = postgres(url, { max: 1, connect_timeout: 3, onnotice: () => {} });
  try {
    await client`select 1`;
    return true;
  } catch {
    return false;
  } finally {
    await client.end({ timeout: 1 });
  }
}

const available = enabled ? await postgresReachable(adminUrl) : false;

/** The `.env.example` defaults with per-test overrides, as the other worker integration tests do. */
function testEnv(overrides: Record<string, string>): ApiEnv {
  const examplePath = resolve(import.meta.dirname, '../../../../.env.example');
  const parsed = parseDotenv(readFileSync(examplePath, 'utf8'));
  return loadApiEnv({ ...parsed, NODE_ENV: 'test', LOG_LEVEL: 'silent', ...overrides });
}

const suffix = randomBytes(4).toString('hex');
const testDbName = `veilcommerce_lifecycle_devnet_${suffix}`;
const PASSWORD = 'correct horse battery staple';
const INTERNAL_TOKEN = `lifecycle-internal-token-${suffix}-0123456789abcdef`;
const SECRET_ENCRYPTION_KEY = '0'.repeat(64);
const SESSION_COOKIE = 'vc_session';
const ORIGIN = 'http://localhost:3000';
/** Issuer key reference. The deploy below and the issuer's chain signer both derive from it. */
const ISSUER_SECRET_REF = `local-dev://lifecycle-${suffix}`;
/** The devnet genesis wallet pays for every transaction, the issuer's included. Devnet only. */
const WALLET_SEED_REF = 'devnet-genesis://undeployed';
/**
 * Devnet-only password for the level private-state stores. Fixed on purpose: the issuer's store
 * (`privacy-issuer-undeployed`) persists across runs under the worker's working directory, and a random
 * password per run would make the next run unable to open it. Never use this value on any other network.
 */
const PRIVATE_STATE_PASSWORD = 'Lifecycle-devnet-only-2026!Aa';

/** A devnet transaction (proof generation included) can take minutes on a laptop. */
const TX_TIMEOUT_MS = 15 * 60_000;

describe.skipIf(!available)(
  'M5 credential lifecycle on the local devnet (MIDNIGHT_INTEGRATION=1)',
  () => {
    let admin: ReturnType<typeof postgres>;
    let handle: DbHandle;
    let endpoints: MidnightEndpoints;
    let wallet: SeedWallet;
    let contractAddress: string;
    let apiApp: ApiServer;
    let issuerApp: Awaited<ReturnType<typeof buildIssuerApp>>;
    let deps: CredentialIssuanceJobDeps;
    let userId: string;
    let storeId: string;
    let storeSlug: string;
    let productCounter = 0;

    // The holder's secrets for the one entitlement the lifecycle exercises.
    const holderSecret = new Uint8Array(randomBytes(32));
    const entitlementSalt = new Uint8Array(randomBytes(32));
    let entitlementId: string;
    let orderId: string;
    let commitmentHex: string;
    let credentialId: string;
    let challengeId: string;
    let challengeHex: string;

    const apiCall = (method: 'GET' | 'POST', path: string, payload?: unknown) =>
      apiApp.inject({
        method,
        url: `/v1/public/stores/${storeSlug}/orders/${orderId}/entitlements/${entitlementId}${path}`,
        headers: { origin: ORIGIN },
        ...(payload !== undefined ? { payload: payload as string } : {}),
      });

    function openingFor(): {
      holderSecret: Uint8Array;
      entitlementSalt: Uint8Array;
      scope: Uint8Array;
      entitlementId: Uint8Array;
    } {
      return {
        holderSecret,
        entitlementSalt,
        scope: storeScope(storeId),
        entitlementId: entitlementIdBytes(entitlementId),
      };
    }

    beforeAll(async () => {
      endpoints = endpointsFromEnv({ MIDNIGHT_NETWORK_ID: 'undeployed' });

      // 1. Deploy the contract with the same issuer key the issuer will later resolve from its reference.
      wallet = await buildSeedWallet({ endpoints, seedHex: GENESIS_DEV_SEED });
      await wallet.start();
      await wallet.waitUntilSynced();
      const deployProviders = buildChainProviders({
        endpoints,
        wallet,
        privateStateStoreName: `lifecycle-deploy-${suffix}`,
        privateStatePassword: PRIVATE_STATE_PASSWORD,
      });
      const deployed = await PurchaseEntitlementIssuerChain.deploy({
        endpoints,
        providers: deployProviders,
        issuerSecretKey: resolveIssuerSecretKey(ISSUER_SECRET_REF),
      });
      contractAddress = deployed.contractAddress;

      // 2. Database, API (with the contract address the credential routes need), a merchant and a store.
      admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
      await admin.unsafe(`CREATE DATABASE "${testDbName}"`);
      const url = new URL(adminUrl);
      url.pathname = `/${testDbName}`;
      handle = createDb(url.toString(), { max: 3 });
      await runMigrations(handle);

      apiApp = await buildServer({
        env: testEnv({
          DATABASE_URL: url.toString(),
          APP_BASE_URL: ORIGIN,
          REDIS_URL: '',
          MIDNIGHT_NETWORK_ID: 'undeployed',
          MIDNIGHT_CONTRACT_ADDRESS: contractAddress,
          MIDNIGHT_NODE_URL: endpoints.nodeUrl,
          MIDNIGHT_INDEXER_URL: endpoints.indexerUrl,
          MIDNIGHT_INDEXER_WS_URL: endpoints.indexerWsUrl,
          MIDNIGHT_PROOF_SERVER_URL: endpoints.proofServerUrl,
          SECRET_ENCRYPTION_KEY,
        }),
        db: handle,
        rateLimit: { max: 10_000, timeWindow: '1 minute' },
      });
      await apiApp.ready();

      const registered = await apiApp.inject({
        method: 'POST',
        url: '/v1/auth/register',
        headers: { origin: ORIGIN },
        payload: {
          email: `lifecycle-${suffix}@example.com`,
          password: PASSWORD,
          orgName: 'Lifecycle Org',
        },
      });
      expect(registered.statusCode, registered.body).toBe(201);
      const token =
        registered.cookies.find((cookie) => cookie.name === SESSION_COOKIE)?.value ?? '';
      userId = (registered.json() as { user: { id: string } }).user.id;

      storeSlug = `lifecycle-shop-${suffix}`;
      const createdStore = await apiApp.inject({
        method: 'POST',
        url: '/v1/stores',
        headers: { origin: ORIGIN },
        cookies: { [SESSION_COOKIE]: token },
        payload: { name: storeSlug, slug: storeSlug, currency: 'USD' },
      });
      expect(createdStore.statusCode, createdStore.body).toBe(201);
      storeId = createdStore.json().id as string;

      // The public credential routes only serve published stores.
      const published = await apiApp.inject({
        method: 'PATCH',
        url: `/v1/stores/${storeId}`,
        headers: { origin: ORIGIN },
        cookies: { [SESSION_COOKIE]: token },
        payload: { status: 'published' },
      });
      expect(published.statusCode, published.body).toBe(200);

      // 3. The issuer, backed by the chain: its signer submits the real issue and revoke transactions.
      issuerApp = await buildIssuerApp({
        logLevel: 'silent',
        networkId: 'undeployed',
        contractAddress,
        issuerSecretRef: ISSUER_SECRET_REF,
        internalToken: INTERNAL_TOKEN,
        chain: {
          endpoints,
          walletSeedRef: WALLET_SEED_REF,
          privateStatePassword: PRIVATE_STATE_PASSWORD,
        },
      });
      const address = await issuerApp.listen({ port: 0, host: '127.0.0.1' });
      deps = {
        db: handle,
        issuer: new IssuerClient({ baseUrl: address, internalToken: INTERNAL_TOKEN }),
      };
    }, TX_TIMEOUT_MS);

    afterAll(async () => {
      await apiApp?.close();
      await issuerApp?.close();
      await handle?.close();
      await wallet?.stop();
      if (admin) {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
        await admin.end({ timeout: 2 });
      }
    }, 60_000);

    /** A paid order with one active entitlement, fulfilled through the same path webhooks use. */
    async function seedEntitlement(): Promise<void> {
      productCounter += 1;
      const label = `lifecycle-${suffix}-${productCounter}`;
      const buyerEmail = `buyer-${label}@example.com`;

      const productId = await withStoreScope(handle, storeId, async (scope) => {
        const product = await productsRepository.create(
          scope,
          { slug: label, title: `Lifecycle product ${productCounter}`, priceMinor: 1_000n },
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

      orderId = await withServiceScope(handle, async (scope) => {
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
              titleSnapshot: `Lifecycle product ${productCounter}`,
              unitPriceMinorSnapshot: 1_000n,
              currencySnapshot: 'USD',
            },
          ],
        });
        await ordersRepository.transition(scope, created.id, 'paid', {}, storeId);
        await fulfillmentRepository.fulfillOrder(scope, storeId, created.id);
        return created.id;
      });

      const ids = await withServiceScope(handle, async (scope) => {
        const items = await ordersRepository.getItemsForOrder(scope, orderId, storeId);
        const rows = await entitlementsRepository.listByOrderItemIds(
          scope,
          storeId,
          items.map((item) => item.id),
        );
        return rows.map((row) => row.id);
      });
      expect(ids).toHaveLength(1);
      entitlementId = ids[0] ?? '';
    }

    it(
      'claims the entitlement through the API with a holder-signed, real commitment',
      async () => {
        await seedEntitlement();
        const opening = openingFor();
        commitmentHex = bytesToHex(
          commitmentFor({
            holderSecret: opening.holderSecret,
            salt: opening.entitlementSalt,
            scope: opening.scope,
            entitlementId: opening.entitlementId,
          }),
        );

        // The claim signature covers a server-issued one-time nonce (claimMessage v2, T11).
        const nonce = await apiCall('POST', '/credential-claim-challenges');
        expect(nonce.statusCode, nonce.body).toBe(201);
        const claimChallenge = nonce.json().challenge as string;

        const claim = await apiCall('POST', '/credential-claim', {
          commitment: commitmentHex,
          holderPublicKey: holderPublicKeyHex(holderSecret),
          signature: signClaim(holderSecret, entitlementId, commitmentHex, claimChallenge),
          challenge: claimChallenge,
        });
        expect(claim.statusCode, claim.body).toBeLessThan(300);

        const descriptor = await apiCall('GET', '/credential');
        expect(descriptor.statusCode, descriptor.body).toBe(200);
        expect(descriptor.json()).toMatchObject({
          claimed: true,
          contractAddress,
          networkId: 'undeployed',
          scopeHex: bytesToHex(storeScope(storeId)),
        });

        const row = await withServiceScope(handle, (scope) =>
          privacyCredentialsRepository.getByEntitlementId(scope, storeId, entitlementId),
        );
        expect(row?.commitment).toBe(commitmentHex);
        credentialId = row?.id ?? '';
        expect(credentialId).not.toBe('');
      },
      TX_TIMEOUT_MS,
    );

    it(
      'the worker issues the commitment on chain: unclaimed -> active, visible to the issuer contract',
      async () => {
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
        expect(row?.contractAddress).toBe(contractAddress);
        expect(row?.issueTxRef).toEqual(expect.any(String));

        const issuer = await PurchaseEntitlementIssuerChain.connect({
          endpoints,
          providers: buildChainProviders({
            endpoints,
            wallet,
            privateStateStoreName: `lifecycle-read-${suffix}`,
            privateStatePassword: PRIVATE_STATE_PASSWORD,
          }),
          issuerSecretKey: resolveIssuerSecretKey(ISSUER_SECRET_REF),
          contractAddress,
        });
        expect(await issuer.findByCommitment(commitmentHex)).toBe('issued');
      },
      TX_TIMEOUT_MS,
    );

    it(
      'the holder proves on chain and the verifier API reports the challenge verified',
      async () => {
        const challenge = await apiCall('POST', '/credential-challenges');
        expect(challenge.statusCode, challenge.body).toBe(201);
        challengeId = challenge.json().challengeId as string;
        challengeHex = challenge.json().challenge as string;
        expect(challengeHex).toMatch(/^[0-9a-f]{64}$/i);

        const proofProviders = buildChainProviders({
          endpoints,
          wallet,
          privateStateStoreName: `lifecycle-holder-${suffix}`,
          privateStatePassword: PRIVATE_STATE_PASSWORD,
        });
        await proveEntitlementOnChain({
          providers: proofProviders,
          contractAddress,
          opening: openingFor(),
          challenge: hexToBytes(challengeHex),
          epoch: 1n,
          expiresAtSeconds: BigInt(Math.floor(Date.now() / 1000) + 3600),
        });

        expect(
          await isProofFulfilled({
            endpoints,
            contractAddress,
            proofRecord: proofRecordFor(
              hexToBytes(challengeHex),
              storeScope(storeId),
              entitlementIdBytes(entitlementId),
            ),
          }),
        ).toBe(true);

        // The verifier route reads the indexer; the indexer can lag the node by a few blocks.
        let status = '';
        for (let attempt = 0; attempt < 60 && status !== 'verified'; attempt += 1) {
          const response = await apiCall('GET', `/credential-challenges/${challengeId}`);
          expect(response.statusCode, response.body).toBe(200);
          status = String(response.json().status);
          if (status !== 'verified')
            await new Promise((resolveTimer) => setTimeout(resolveTimer, 5_000));
        }
        expect(status).toBe('verified');
      },
      TX_TIMEOUT_MS,
    );

    it(
      'rejects a replayed challenge on chain',
      async () => {
        const proofProviders = buildChainProviders({
          endpoints,
          wallet,
          privateStateStoreName: `lifecycle-replay-${suffix}`,
          privateStatePassword: PRIVATE_STATE_PASSWORD,
        });
        await expect(
          proveEntitlementOnChain({
            providers: proofProviders,
            contractAddress,
            opening: openingFor(),
            challenge: hexToBytes(challengeHex),
            epoch: 1n,
            expiresAtSeconds: BigInt(Math.floor(Date.now() / 1000) + 3600),
          }),
        ).rejects.toThrow();
      },
      TX_TIMEOUT_MS,
    );

    it(
      'the worker revokes: the API stops issuing challenges, and a proof made after revoke is rejected on chain',
      async () => {
        // A challenge issued while the credential is still active, to prove against after revocation.
        const beforeRevoke = await apiCall('POST', '/credential-challenges');
        expect(beforeRevoke.statusCode, beforeRevoke.body).toBe(201);
        const staleChallenge = hexToBytes(beforeRevoke.json().challenge as string);

        await processRevokeCredential(deps, {
          type: 'revoke_credential',
          storeId,
          credentialId,
          reason: 'refund_confirmed',
        });

        const descriptor = await apiCall('GET', '/credential');
        expect(descriptor.json()).toMatchObject({ credentialStatus: 'revoked' });

        // The API refuses new challenges for a revoked entitlement (anti-enumeration 404).
        const afterRevoke = await apiCall('POST', '/credential-challenges');
        expect(afterRevoke.statusCode, afterRevoke.body).toBe(404);

        const proofProviders = buildChainProviders({
          endpoints,
          wallet,
          privateStateStoreName: `lifecycle-revoked-${suffix}`,
          privateStatePassword: PRIVATE_STATE_PASSWORD,
        });
        await expect(
          proveEntitlementOnChain({
            providers: proofProviders,
            contractAddress,
            opening: openingFor(),
            challenge: staleChallenge,
            epoch: 1n,
            expiresAtSeconds: BigInt(Math.floor(Date.now() / 1000) + 3600),
          }),
        ).rejects.toThrow(/revoked/i);
      },
      TX_TIMEOUT_MS,
    );
  },
);
