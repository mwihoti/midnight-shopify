/**
 * Readiness probes for GET /ready.
 *
 * A probe resolves when the dependency answered and rejects otherwise. Probes are injected into
 * `buildServer` so unit tests can use fakes; `createInfraProbes` wires the real PostgreSQL and
 * Redis clients for the running process.
 *
 * The DB probe goes through @veilcommerce/db `createDb()` (postgres.js pool + Drizzle) with a
 * one-connection pool, so readiness exercises the same driver configuration the application will
 * use. Redis uses ioredis with the offline queue disabled so PING fails fast when disconnected.
 */
import { createDb } from '@veilcommerce/db';
import type { FastifyBaseLogger } from 'fastify';
import { Redis } from 'ioredis';

export type ReadinessProbe = () => Promise<void>;

export interface ReadinessProbes {
  db: ReadinessProbe;
  redis: ReadinessProbe;
}

export interface DependencyStatus {
  status: 'ok' | 'error';
  latencyMs: number;
  /** Short, non-sensitive reason (never a connection string). */
  error?: string;
}

export interface ReadinessReport {
  status: 'ok' | 'degraded';
  checks: Record<keyof ReadinessProbes, DependencyStatus> & {
    process: { status: 'ok' | 'error'; underPressure: boolean };
  };
}

export const PROBE_TIMEOUT_MS = 2_000;

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Keep failure reasons generic so a readiness response never echoes credentials or hosts. */
function sanitizeReason(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return code;
    return error.message.length > 120 ? `${error.message.slice(0, 117)}...` : error.message;
  }
  return 'unknown error';
}

export async function runProbe(probe: ReadinessProbe, label: string): Promise<DependencyStatus> {
  const startedAt = performance.now();
  try {
    await withTimeout(probe(), PROBE_TIMEOUT_MS, label);
    return { status: 'ok', latencyMs: Math.round(performance.now() - startedAt) };
  } catch (error) {
    return {
      status: 'error',
      latencyMs: Math.round(performance.now() - startedAt),
      error: sanitizeReason(error),
    };
  }
}

export async function runReadiness(
  probes: ReadinessProbes,
  underPressure: boolean,
): Promise<ReadinessReport> {
  const [db, redis] = await Promise.all([
    runProbe(probes.db, 'db'),
    runProbe(probes.redis, 'redis'),
  ]);
  const processStatus = underPressure ? 'error' : 'ok';
  const healthy = db.status === 'ok' && redis.status === 'ok' && processStatus === 'ok';
  return {
    status: healthy ? 'ok' : 'degraded',
    checks: { db, redis, process: { status: processStatus, underPressure } },
  };
}

export interface InfraProbes extends ReadinessProbes {
  close: () => Promise<void>;
}

export interface InfraProbeOptions {
  databaseUrl: string;
  redisUrl: string;
  logger?: FastifyBaseLogger | undefined;
}

/** Real PostgreSQL + Redis probes with one tiny connection each; closed via `close()`. */
export function createInfraProbes(options: InfraProbeOptions): InfraProbes {
  // One-connection pool; the probe never assumes a tenant or service role, it only runs
  // `select 1` through the underlying postgres.js client.
  const dbHandle = createDb(options.databaseUrl, { max: 1 });

  const redis = new Redis(options.redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: PROBE_TIMEOUT_MS,
    retryStrategy: (attempt) => Math.min(attempt * 500, 5_000),
  });
  redis.on('error', (error: Error) => {
    options.logger?.warn({ err: { code: (error as { code?: string }).code } }, 'redis error');
  });

  return {
    async db() {
      await dbHandle.db.$client`select 1`;
    },
    async redis() {
      if (redis.status === 'wait') {
        await redis.connect();
      }
      const pong = await redis.ping();
      if (pong !== 'PONG') throw new Error(`unexpected PING reply: ${pong}`);
    },
    async close() {
      await Promise.allSettled([dbHandle.close(), redis.quit().catch(() => redis.disconnect())]);
    },
  };
}
