/**
 * Fastify server factory.
 *
 * `buildServer({ env, ... })` takes an already-validated `ApiEnv` (callers run `loadApiEnv`, which
 * aggregates every problem into one readable failure) and assembles a production-shaped instance:
 * structured logging with secret redaction, request ids, security headers, CORS locked to
 * APP_BASE_URL, rate limiting, overload protection, proxy trust driven by TRUST_PROXY (default off),
 * cookie parsing, session resolution, the CSRF guard and Zod-validated routes. It binds no port, so
 * tests `inject()` against it and the Next.js route handler in apps/web hosts it in-process
 * (ADR-0010).
 *
 * Database: one `DbHandle` per instance, decorated as `app.db`. When the caller does not pass one
 * it is created from `env.DATABASE_URL` (pool max 3 on Vercel, 5 elsewhere), owned by the instance
 * and closed in `onClose`; a caller-supplied handle is never closed here. `assertRestrictedLogin`
 * runs once during build, before any route accepts traffic (THREAT_MODEL T1): outside APP_ENV=local
 * a superuser / BYPASSRLS / table-owner login makes `buildServer` reject.
 */
import { randomUUID } from 'node:crypto';

import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import sensible from '@fastify/sensible';
import underPressure from '@fastify/under-pressure';
import type { ApiEnv } from '@veilcommerce/config';
import { assertRestrictedLogin, createDb, type DbHandle } from '@veilcommerce/db';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';

import { createErrorHandler, notFoundHandler } from './errors.js';
import { registerCsrfGuard } from './plugins/csrf.js';
import { registerSession } from './plugins/session.js';
import { createDbProbe, createRedisProbe, type ReadinessProbes } from './readiness.js';
import { healthRoutes } from './routes/health.js';
import { API_VERSION_PREFIX, v1Routes } from './routes/v1/index.js';

export interface RateLimitSettings {
  max: number;
  timeWindow: string | number;
}

/** Global default; auth routes and webhooks use stricter per-route policies. */
export const DEFAULT_RATE_LIMIT: RateLimitSettings = { max: 120, timeWindow: '1 minute' };

/** Pool size for the owned handle: Vercel functions are many and small, a process is one and larger. */
export const VERCEL_POOL_MAX = 3;
export const DEFAULT_POOL_MAX = 5;

/** Logger paths whose values are replaced with "[Redacted]" before anything is written. */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["x-webhook-secret"]',
  'res.headers["set-cookie"]',
  '*.secret',
  '*.password',
  '*.token',
  '*.apiKey',
  '*.api_key',
  '*.authorization',
  '*.cookie',
];

export interface BuildServerOptions {
  /** Validated with `loadApiEnv` by the caller (process entrypoint, Vercel bridge, tests). */
  env: ApiEnv;
  /**
   * Application database handle. Omit to have the server create one from `env.DATABASE_URL`
   * (closed on `app.close()`); pass one to share it (the caller keeps ownership and closes it).
   */
  db?: DbHandle | undefined;
  /**
   * Overrides for the GET /ready probes. Defaults: `select 1` through `app.db` under the app role;
   * Redis PING only when `env.REDIS_URL` is set (`redis: "not-configured"` otherwise).
   */
  probes?: Partial<ReadinessProbes> | undefined;
  /** Human-readable logs for local development; never in production. */
  prettyLogs?: boolean | undefined;
  /** Use an existing pino-compatible logger instead of creating one (its own redaction applies). */
  logger?: FastifyBaseLogger | undefined;
  /** Override the pino level (defaults to env.LOG_LEVEL). Ignored when `logger` is given. */
  logLevel?: string | undefined;
  rateLimit?: Partial<RateLimitSettings> | undefined;
  /**
   * Skip `assertRestrictedLogin` (THREAT_MODEL T1). Only for unit tests with a stub `db`; the real
   * dev superuser is tolerated with a warning under APP_ENV=local, so there is no reason to set it
   * against a real database.
   */
  skipLoginCheck?: boolean | undefined;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** The validated environment this instance was built with. */
    env: ApiEnv;
    /** Application database handle; always go through the scope helpers, never `db.db` directly. */
    db: DbHandle;
  }
}

export type ApiServer = FastifyInstance;

export function poolMaxFor(processEnv: NodeJS.ProcessEnv = process.env): number {
  return processEnv.VERCEL === '1' ? VERCEL_POOL_MAX : DEFAULT_POOL_MAX;
}

export async function buildServer(options: BuildServerOptions): Promise<ApiServer> {
  const { env } = options;
  const isProduction = env.NODE_ENV === 'production';
  const limits = { ...DEFAULT_RATE_LIMIT, ...options.rateLimit };

  const loggerOptions =
    options.logger !== undefined
      ? { loggerInstance: options.logger }
      : {
          logger: {
            level: options.logLevel ?? env.LOG_LEVEL,
            redact: { paths: LOG_REDACT_PATHS, censor: '[Redacted]' },
            ...(options.prettyLogs && !isProduction
              ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
              : {}),
          },
        };

  const app = Fastify({
    ...loggerOptions,
    // Reuse a well-formed upstream x-request-id (from our own proxy) or mint a UUID.
    requestIdHeader: false,
    genReqId: (request) => {
      const incoming = request.headers['x-request-id'];
      return typeof incoming === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(incoming)
        ? incoming
        : randomUUID();
    },
    // Deliberate (THREAT_MODEL T16/T19): X-Forwarded-* are trusted only when TRUST_PROXY says so.
    // Default false, so request.ip (rate-limit key, logs) is the socket peer and cannot be spoofed
    // by a client that reaches the API directly. Set a CIDR list behind a real reverse proxy.
    trustProxy: env.TRUST_PROXY,
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  // Runtime schemas: route `schema` objects are Zod schemas, validated and serialized natively.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  // Database handle: shared or owned. Everything below that can fail must release an owned pool,
  // otherwise a refused boot (bad login, unreachable Postgres) leaks connections.
  const ownsDb = options.db === undefined;
  const db = options.db ?? createDb(env.DATABASE_URL, { max: poolMaxFor() });
  try {
    if (options.skipLoginCheck !== true) {
      // THREAT_MODEL T1: refuse a login that bypasses RLS outside APP_ENV=local; warn locally.
      await assertRestrictedLogin(db, { appEnv: env.APP_ENV, logger: app.log });
    }

    app.decorate('env', env);
    app.decorate('db', db);
    if (ownsDb) {
      app.addHook('onClose', async () => {
        await db.close();
      });
    }

    await app.register(helmet, { global: true });
    await app.register(cors, {
      origin: env.APP_BASE_URL,
      credentials: true,
      methods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['content-type', 'authorization', 'idempotency-key', 'x-request-id'],
      exposedHeaders: [
        'x-request-id',
        'x-ratelimit-limit',
        'x-ratelimit-remaining',
        'x-ratelimit-reset',
      ],
    });
    await app.register(sensible);
    await app.register(rateLimit, {
      global: true,
      max: limits.max,
      timeWindow: limits.timeWindow,
      addHeadersOnExceeding: {
        'x-ratelimit-limit': true,
        'x-ratelimit-remaining': true,
        'x-ratelimit-reset': true,
      },
      addHeaders: {
        'x-ratelimit-limit': true,
        'x-ratelimit-remaining': true,
        'x-ratelimit-reset': true,
        'retry-after': true,
      },
    });
    await app.register(underPressure, {
      maxEventLoopDelay: 1_000,
      maxEventLoopUtilization: 0.98,
      exposeStatusRoute: false, // /health and /ready below are the only health endpoints
    });

    // Cookie parsing first (onRequest), then the CSRF guard (needs only the cookie's presence, so a
    // rejected cross-site mutation costs no database round trip), then session resolution.
    await app.register(cookie, { hook: 'onRequest' });
    registerCsrfGuard(app, { appBaseUrl: env.APP_BASE_URL });
    registerSession(app, { db });

    app.setErrorHandler(createErrorHandler({ exposeInternalErrors: !isProduction }));
    // Rate-limit unknown routes too so scanners cannot bypass the limiter with 404s.
    app.setNotFoundHandler({ preHandler: app.rateLimit() }, notFoundHandler);

    // Readiness: the DB probe shares `app.db`; Redis only when configured (or when a test fakes it).
    const redis =
      options.probes?.redis !== undefined || env.REDIS_URL === undefined
        ? undefined
        : createRedisProbe(env.REDIS_URL, app.log);
    if (redis) {
      app.addHook('onClose', async () => {
        await redis.close();
      });
    }
    const probes: ReadinessProbes = {
      db: options.probes?.db ?? createDbProbe(db),
      redis: options.probes?.redis ?? redis?.probe,
    };

    await app.register(healthRoutes, { probes });
    await app.register(v1Routes, { env, prefix: API_VERSION_PREFIX });
  } catch (error) {
    if (ownsDb) await db.close().catch(() => undefined);
    throw error;
  }

  return app;
}
