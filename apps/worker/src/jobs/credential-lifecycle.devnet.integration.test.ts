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
