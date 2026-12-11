/**
 * Test helpers: a validated ServerEnv built from the repo-root .env.example (placeholder values
 * only) and fake readiness probes. Not shipped in the build (only reachable from *.test.ts, which
 * the bundle entry `src/index.ts` never imports).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { type EnvSource, loadServerEnv, type ServerEnv } from '@veilcommerce/config';
import { parse as parseDotenv } from 'dotenv';

import type { ReadinessProbes } from './readiness.js';

export function exampleEnvSource(overrides: EnvSource = {}): EnvSource {
  const examplePath = resolve(import.meta.dirname, '../../../.env.example');
  const parsed = parseDotenv(readFileSync(examplePath, 'utf8'));
  return { ...parsed, NODE_ENV: 'test', LOG_LEVEL: 'silent', ...overrides };
}

export function testEnv(overrides: EnvSource = {}): ServerEnv {
  return loadServerEnv(exampleEnvSource(overrides));
}

export const okProbes: ReadinessProbes = {
  db: async () => undefined,
  redis: async () => undefined,
};

export function failingProbe(message: string): () => Promise<void> {
  return async () => {
    throw new Error(message);
  };
}
