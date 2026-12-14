/**
 * Test helpers: a validated ApiEnv built from the repo-root .env.example (placeholder values
 * only), fake readiness probes and a stub DbHandle for unit tests that must never reach Postgres.
 * Not shipped in the build (only reachable from *.test.ts, which the bundle entry `src/index.ts`
 * never imports). The Vercel bridge in apps/web builds its own env with `loadApiEnv`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { type ApiEnv, type EnvSource, loadApiEnv } from '@veilcommerce/config';
import { APP_ROLE, type Db, type DbHandle, SERVICE_ROLE } from '@veilcommerce/db';
import { parse as parseDotenv } from 'dotenv';

import type { ReadinessProbes } from './readiness.js';

export function exampleEnvSource(overrides: EnvSource = {}): EnvSource {
  const examplePath = resolve(import.meta.dirname, '../../../.env.example');
  const parsed = parseDotenv(readFileSync(examplePath, 'utf8'));
  return { ...parsed, NODE_ENV: 'test', LOG_LEVEL: 'silent', ...overrides };
}

export function testEnv(overrides: EnvSource = {}): ApiEnv {
  return loadApiEnv(exampleEnvSource(overrides));
}

export const okProbes: Required<ReadinessProbes> = {
  db: async () => undefined,
  redis: async () => undefined,
};

export function failingProbe(message: string): () => Promise<void> {
  return async () => {
    throw new Error(message);
  };
}

/**
 * A `DbHandle` whose every query throws. Unit tests pass it with `skipLoginCheck: true` so a test
 * that accidentally needs the database fails loudly (500 INTERNAL with the message below) instead
 * of silently depending on a local Postgres.
 */
export function stubDb(): DbHandle {
  const refuse = (): never => {
    throw new Error('stub DbHandle: this test must not touch the database');
  };
  const db = { transaction: refuse, execute: refuse, select: refuse, $client: refuse };
  return {
    db: db as unknown as Db,
    close: async () => undefined,
    options: { max: 1, appRole: APP_ROLE, serviceRole: SERVICE_ROLE },
  };
}
