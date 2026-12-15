/**
 * Readiness probes for GET /ready.
 *
 * A probe resolves when the dependency answered and rejects otherwise. `buildServer` wires the
 * real probes from the application `DbHandle` and `REDIS_URL`; unit tests pass fakes through
 * `BuildServerOptions.probes`.
 *
 * - DB: `select 1` through the SHARED application handle under `withPublicScope` (app role, no
 *   tenant), so readiness exercises exactly the pool and role switch request handlers use. No
 *   second pool is opened for probing.
 * - Redis: ioredis with the offline queue disabled so PING fails fast. Redis is optional for the
 *   HTTP API (M1 design §2): when `REDIS_URL` is unset the probe is skipped and the report says
 *   `redis: "not-configured"`, which does not degrade readiness.
 * - Storage: NOT a probe. `createStorage` either produced a port at boot or it did not, and asking
 *   object storage for a round trip on every readiness check would cost egress on a free tier
 *   (plan §13). The report therefore carries a static description - the driver and whether it is
 *   durable - in the same shape as the `redis: "not-configured"` branch: unconfigured storage does
 *   not degrade readiness, because M2 design §2.4 requires only the asset routes to fail (503)
 *   while the rest of the API keeps working. A non-durable driver is reported as such, with its
 *   label, so a deployment that is quietly keeping merchant files on an ephemeral disk is visible.
 */
import { type DbHandle, withPublicScope } from '@veilcommerce/db';
import type { StorageDriverId } from '@veilcommerce/storage';
import { sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { Redis } from 'ioredis';

export type ReadinessProbe = () => Promise<void>;

/**
 * Static, non-secret description of the active storage port (never a bucket, endpoint or key).
 * `durable: false` means the `memory` or `fs` driver: bytes do not survive a restart.
 */
export interface StorageStatus {
  driver: StorageDriverId;
  durable: boolean;
  /** Human-readable marker for a non-durable driver; absent when durable. */
  label?: string | undefined;
}

export type OptionalStorageStatus = StorageStatus | typeof NOT_CONFIGURED;

export interface ReadinessProbes {
  db: ReadinessProbe;
  /** Absent when Redis is not configured for this deployment. */
  redis?: ReadinessProbe | undefined;
}

/**
 * What {@link runReadiness} reads: the probes plus the static facts that need no round trip.
 *
 * `storage` is deliberately NOT part of {@link ReadinessProbes}: that type is the set of callables a
 * caller may override (`BuildServerOptions.probes`, `Required<ReadinessProbes>` in the test
 * helpers), and a description is not a probe. `buildServer` passes an object carrying both, so the
 * value reaches here even though the route only declares the narrower type.
 */
export interface ReadinessInputs extends ReadinessProbes {
  /**
   * The storage port built at boot, described. `"not-configured"` (or absent) when `createStorage`
   * refused the configuration, which fails only the asset routes (design §2.4).
   */
  storage?: OptionalStorageStatus | undefined;
}

export interface DependencyStatus {
  status: 'ok' | 'error';
  latencyMs: number;
  /** Short, non-sensitive reason (never a connection string). */
  error?: string;
}

export const NOT_CONFIGURED = 'not-configured' as const;
export type OptionalDependencyStatus = DependencyStatus | typeof NOT_CONFIGURED;

export interface ReadinessReport {
  status: 'ok' | 'degraded';
  checks: {
    db: DependencyStatus;
    redis: OptionalDependencyStatus;
    /** `"not-configured"` when storage could not be built; does not degrade readiness. */
    storage: OptionalStorageStatus;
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
  probes: ReadinessInputs,
  underPressure: boolean,
): Promise<ReadinessReport> {
  const [db, redis] = await Promise.all([
    runProbe(probes.db, 'db'),
    probes.redis === undefined ? Promise.resolve(NOT_CONFIGURED) : runProbe(probes.redis, 'redis'),
  ]);
  const processStatus = underPressure ? 'error' : 'ok';
  const redisHealthy = redis === NOT_CONFIGURED || redis.status === 'ok';
  const healthy = db.status === 'ok' && redisHealthy && processStatus === 'ok';
  return {
    status: healthy ? 'ok' : 'degraded',
    checks: {
      db,
      redis,
      // Reported, never scored: unconfigured or non-durable storage fails the asset routes only.
      storage: probes.storage ?? NOT_CONFIGURED,
      process: { status: processStatus, underPressure },
    },
  };
}

/** `select 1` as the app role through the shared handle; proves pool, login and SET ROLE all work. */
export function createDbProbe(handle: DbHandle): ReadinessProbe {
  return async () => {
    await withPublicScope(handle, async ({ tx }) => {
      await tx.execute(sql`select 1`);
    });
  };
}

export interface RedisProbe {
  probe: ReadinessProbe;
  close: () => Promise<void>;
}

/** One lazy ioredis connection; PING must answer PONG. `close()` quits (or disconnects) it. */
export function createRedisProbe(url: string, logger?: FastifyBaseLogger | undefined): RedisProbe {
  const redis = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: PROBE_TIMEOUT_MS,
    retryStrategy: (attempt) => Math.min(attempt * 500, 5_000),
  });
  redis.on('error', (error: Error) => {
    logger?.warn({ err: { code: (error as { code?: string }).code } }, 'redis error');
  });
  return {
    async probe() {
      if (redis.status === 'wait') {
        await redis.connect();
      }
      const pong = await redis.ping();
      if (pong !== 'PONG') throw new Error(`unexpected PING reply: ${pong}`);
    },
    async close() {
      await redis.quit().catch(() => redis.disconnect());
    },
  };
}

export interface InfraProbes extends ReadinessProbes {
  /** Closes the Redis connection. The `DbHandle` belongs to the caller and is not closed here. */
  close: () => Promise<void>;
}

export interface InfraProbeOptions {
  /** The application handle (shared with request handlers). */
  db: DbHandle;
  /** Omit to skip the Redis probe (`redis: "not-configured"`). */
  redisUrl?: string | undefined;
  logger?: FastifyBaseLogger | undefined;
}

/** Real PostgreSQL (+ optional Redis) probes; closed via `close()`. */
export function createInfraProbes(options: InfraProbeOptions): InfraProbes {
  const redis =
    options.redisUrl === undefined ? undefined : createRedisProbe(options.redisUrl, options.logger);
  return {
    db: createDbProbe(options.db),
    redis: redis?.probe,
    async close() {
      await redis?.close();
    },
  };
}
