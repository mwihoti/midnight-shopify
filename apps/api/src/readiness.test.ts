import { resolve } from 'node:path';

import { config as loadDotenv } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

import {
  createInfraProbes,
  type InfraProbes,
  PROBE_TIMEOUT_MS,
  runProbe,
  runReadiness,
  withTimeout,
} from './readiness.js';
import { failingProbe, okProbes, testEnv } from './test-env.js';

describe('runProbe / runReadiness (unit, fake probes)', () => {
  it('marks a resolved probe ok with a latency', async () => {
    const result = await runProbe(okProbes.db, 'db');
    expect(result).toEqual({ status: 'ok', latencyMs: expect.any(Number) });
  });

  it('uses the error code when available and never leaks long messages', async () => {
    const coded = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
      code: 'ECONNREFUSED',
    });
    const result = await runProbe(async () => {
      throw coded;
    }, 'db');
    expect(result.error).toBe('ECONNREFUSED');

    const verbose = await runProbe(failingProbe('x'.repeat(300)), 'redis');
    expect(verbose.error?.length).toBeLessThanOrEqual(120);
  });

  it('times out hung probes instead of hanging the readiness endpoint', async () => {
    await expect(withTimeout(new Promise<void>(() => undefined), 10, 'hung')).rejects.toThrow(
      /hung timed out after 10ms/,
    );
    expect(PROBE_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it('degrades when the process is under pressure even if dependencies answer', async () => {
    const report = await runReadiness(okProbes, true);
    expect(report.status).toBe('degraded');
    expect(report.checks.process).toEqual({ status: 'error', underPressure: true });
  });
});

/**
 * Integration: real PostgreSQL + Redis. DATABASE_URL / REDIS_URL are resolved exactly like the API
 * process does (shell environment, then the repo-root `.env`; dotenv never overrides exported
 * values), falling back to the `.env.example` defaults only when neither sets them.
 *
 * On developer machines without the compose services these SKIP LOUDLY; when CI=true they FAIL,
 * because the CI job provides both services and a skip there would hide a broken probe.
 */
describe('createInfraProbes (integration, real PostgreSQL + Redis)', () => {
  loadDotenv({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });
  const required =
    process.env.CI !== undefined && !['', '0', 'false'].includes(process.env.CI.toLowerCase());
  const env = testEnv({
    ...(process.env.DATABASE_URL ? { DATABASE_URL: process.env.DATABASE_URL } : {}),
    ...(process.env.REDIS_URL ? { REDIS_URL: process.env.REDIS_URL } : {}),
  });
  let probes: InfraProbes | undefined;

  afterAll(async () => {
    await probes?.close();
  });

  function skipOrFail(ctx: { skip: () => void }, dependency: string, error: string | undefined) {
    const reason = `${dependency} unreachable (${error ?? 'unknown'})`;
    if (required) {
      throw new Error(
        `[apps/api readiness.test] CI=true but ${reason}; the live readiness check must run in CI.`,
      );
    }
    console.warn(
      `\n[apps/api readiness.test] SKIPPED: ${reason}. Start infra/docker-compose.yml to run the ` +
        'real readiness check (URLs come from the shell, then the repo-root .env). CI fails instead.\n',
    );
    ctx.skip();
  }

  it('PostgreSQL answers select 1', async (ctx) => {
    probes ??= createInfraProbes({ databaseUrl: env.DATABASE_URL, redisUrl: env.REDIS_URL });
    const result = await runProbe(probes.db, 'db');
    if (result.status !== 'ok') {
      skipOrFail(ctx, 'PostgreSQL', result.error);
      return;
    }
    expect(result.status).toBe('ok');
  });

  it('Redis answers PING', async (ctx) => {
    probes ??= createInfraProbes({ databaseUrl: env.DATABASE_URL, redisUrl: env.REDIS_URL });
    const result = await runProbe(probes.redis, 'redis');
    if (result.status !== 'ok') {
      skipOrFail(ctx, 'Redis', result.error);
      return;
    }
    expect(result.status).toBe('ok');
  });
});
