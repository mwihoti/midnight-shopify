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
