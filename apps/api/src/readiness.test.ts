import { resolve } from 'node:path';

import { createDb, type DbHandle } from '@veilcommerce/db';
import { NON_DURABLE_STORAGE_LABEL } from '@veilcommerce/storage';
import { config as loadDotenv } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

import {
  createInfraProbes,
  type InfraProbes,
  NOT_CONFIGURED,
  PROBE_TIMEOUT_MS,
  runProbe,
  runReadiness,
  withTimeout,
} from './readiness.js';
import { storageStatusOf } from './server.js';
import { resolveApiStorage } from './storage.js';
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

  it('reports redis as not-configured (and stays ok) when no Redis probe exists', async () => {
    const report = await runReadiness({ db: okProbes.db }, false);
    expect(report.status).toBe('ok');
    expect(report.checks.redis).toBe(NOT_CONFIGURED);
    expect(report.checks.db.status).toBe('ok');
  });

  it('still degrades on a failing Redis probe when one is configured', async () => {
    const report = await runReadiness(
      { db: okProbes.db, redis: failingProbe('ECONNREFUSED') },
      false,
    );
    expect(report.status).toBe('degraded');
    expect(report.checks.redis).toMatchObject({ status: 'error' });
  });
});

/**
 * Storage reporting (M2 design §2.4). Like `redis: "not-configured"`, it is reported and never
 * scored: unconfigured or non-durable storage fails the asset routes (503) and nothing else, so
 * readiness must stay `ok`. The non-durable label is carried so a deployment that is quietly
 * keeping merchant files on an ephemeral disk is visible in the probe output.
 */
describe('storage in the readiness report', () => {
  it('reports the driver and durability without degrading readiness', async () => {
    const durable = await runReadiness(
      { db: okProbes.db, storage: { driver: 's3', durable: true } },
      false,
    );
    expect(durable.status).toBe('ok');
    expect(durable.checks.storage).toEqual({ driver: 's3', durable: true });

    const nonDurable = await runReadiness(
      {
        db: okProbes.db,
        storage: { driver: 'fs', durable: false, label: NON_DURABLE_STORAGE_LABEL },
      },
      false,
    );
    expect(nonDurable.status).toBe('ok');
    expect(nonDurable.checks.storage).toEqual({
      driver: 'fs',
      durable: false,
      label: NON_DURABLE_STORAGE_LABEL,
    });
  });

  it('reports "not-configured" when no port was built, and still answers ok', async () => {
    const report = await runReadiness({ db: okProbes.db }, false);
    expect(report.status).toBe('ok');
    expect(report.checks.storage).toBe(NOT_CONFIGURED);
  });

  it('projects the resolved port exactly as the report expects it', () => {
    // `.env.example` selects the `fs` driver, so a test run gets a real non-durable port.
    const configured = resolveApiStorage(testEnv());
    expect(configured.configured).toBe(true);
    expect(storageStatusOf(configured)).toEqual({
      driver: 'fs',
      durable: false,
      label: NON_DURABLE_STORAGE_LABEL,
    });

    // `fs` with no sink secret cannot mint upload tokens: no port, reported as not-configured.
    const broken = resolveApiStorage(testEnv({ STORAGE_SINK_SECRET: '' }));
    expect(broken.configured).toBe(false);
    expect(storageStatusOf(broken)).toBe(NOT_CONFIGURED);
    if (!broken.configured) {
      // The reason names the variable to set and carries no value of any kind.
      expect(broken.reason).toContain('STORAGE_SINK_SECRET');
    }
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
  let handle: DbHandle | undefined;
  let probes: InfraProbes | undefined;

  function infra(): InfraProbes {
    handle ??= createDb(env.DATABASE_URL, { max: 1 });
    probes ??= createInfraProbes({ db: handle, redisUrl: env.REDIS_URL });
    return probes;
  }

  afterAll(async () => {
    await probes?.close();
    await handle?.close();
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

  it('PostgreSQL answers select 1 through the shared handle under the app role', async (ctx) => {
    const result = await runProbe(infra().db, 'db');
    if (result.status !== 'ok') {
      skipOrFail(ctx, 'PostgreSQL', result.error);
      return;
    }
    expect(result.status).toBe('ok');
  });

  it('Redis answers PING', async (ctx) => {
    const redis = infra().redis;
    expect(redis).toBeDefined();
    if (!redis) return;
    const result = await runProbe(redis, 'redis');
    if (result.status !== 'ok') {
      skipOrFail(ctx, 'Redis', result.error);
      return;
    }
    expect(result.status).toBe('ok');
  });

  it('omits the Redis probe when no REDIS_URL is given', () => {
    handle ??= createDb(env.DATABASE_URL, { max: 1 });
    const without = createInfraProbes({ db: handle });
    expect(without.redis).toBeUndefined();
  });
});
