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
 * Storage: one `StoragePort` per instance, decorated as `app.storage` on the ROOT instance (M2
 * design §2.4 and §7). A configuration that `createStorage` refuses is reported rather than fatal:
 * `app.storage.configured === false` makes the asset routes answer `503` naming the variable while
 * the rest of the API keeps serving, and the readiness report carries the driver and whether it is
 * durable as `checks.storage` (see `readiness.ts`; `routes/health.ts` has to declare the field in
 * `readinessResponseSchema` before the serializer puts it on the wire).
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
import { type ApiEnv, DEFAULT_RATE_LIMIT_MAX } from '@veilcommerce/config';
import { assertRestrictedLogin, createDb, type DbHandle } from '@veilcommerce/db';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyRequest,
} from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';

import { createErrorHandler, notFoundHandler } from './errors.js';
import { registerCsrfGuard } from './plugins/csrf.js';
import { registerSession } from './plugins/session.js';
import {
  createDbProbe,
  createRedisProbe,
  NOT_CONFIGURED,
  type OptionalStorageStatus,
  type ReadinessInputs,
} from './readiness.js';
import { healthRoutes } from './routes/health.js';
import { API_VERSION_PREFIX, v1Routes } from './routes/v1/index.js';
import { type ApiStorage, resolveApiStorage } from './storage.js';

export interface RateLimitSettings {
  max: number;
  timeWindow: string | number;
}

/**
 * Global default; auth routes and webhooks use stricter per-route policies. `max` is the schema
 * default of `RATE_LIMIT_MAX`, which `buildServer` reads from the env instead (so the two cannot
 * drift); an explicit `options.rateLimit` still wins over both.
 */
export const DEFAULT_RATE_LIMIT: RateLimitSettings = {
  max: DEFAULT_RATE_LIMIT_MAX,
  timeWindow: '1 minute',
};

/** Pool size for the owned handle: Vercel functions are many and small, a process is one and larger. */
export const VERCEL_POOL_MAX = 3;
export const DEFAULT_POOL_MAX = 5;

/**
 * Logger paths whose values are replaced with "[Redacted]" before anything is written.
 *
 * The M2 additions are object storage (design §2.5, THREAT_MODEL T17): an object key names a
 * private bucket path, a presigned URL grants access to it, and a sink token embeds the key, so a
 * token is as sensitive as a key. Both the flat and the `*.`-prefixed form of each name are listed,
 * because pino's `*` matches exactly one level: `*.objectKey` alone would miss a top-level field.
 * `intent.url` is the `UploadIntent.url` the asset routes hand the browser.
 *
 * The request URL itself can carry a sink token (`PUT /v1/uploads/<token>`) and cannot be fixed with
 * a redaction path, because the secret is part of the value; {@link redactSensitiveUrl} rewrites it
 * in the `req` serializer instead.
 */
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
  // Object storage (M2): keys, addresses and sink tokens.
  'objectKey',
  '*.objectKey',
  'object_key',
  '*.object_key',
  'intent.url',
  '*.intent.url',
  'uploadUrl',
  '*.uploadUrl',
  'signedUrl',
  '*.signedUrl',
  'sinkToken',
  '*.sinkToken',
  // A content hash is not an address by itself, but it identifies the exact file a merchant sells
  // and is one half of what a leaked key needs to be useful. Nothing logs it today; this keeps it
  // that way if a future handler adds a verdict to its log line.
  'contentHash',
  '*.contentHash',
  'content_hash',
  '*.content_hash',
];

/** Route prefix whose next path segment is a credential, not an identifier (design §7.3). */
export const SINK_URL_PREFIX = '/v1/uploads/';

/**
 * Longest path parameter the router accepts. Raised from Fastify's default of 100 for the sink
 * token of design §7.3; every other parameter in the API is a UUID or a slug, so the bound still
 * does its job of keeping router work finite.
 */
export const MAX_PARAM_LENGTH = 2048;

/**
 * Mask a sink token that travelled in the request line. `PUT /v1/uploads/<token>` is the only such
 * path in the API; the token embeds the object key, so logging it verbatim would put a private
 * bucket path and a usable credential into every request log (THREAT_MODEL T17).
 */
export function redactSensitiveUrl(url: string): string {
  const prefixAt = url.indexOf(SINK_URL_PREFIX);
  if (prefixAt === -1) return url;
  const from = prefixAt + SINK_URL_PREFIX.length;
  if (from >= url.length) return url;
  // Keep anything after the token segment (a query string, a further segment) so the shape of an
  // unexpected request is still visible in the log.
  const rest = url.slice(from).search(/[/?#]/);
  return rest === -1
    ? `${url.slice(0, from)}[Redacted]`
    : `${url.slice(0, from)}[Redacted]${url.slice(from + rest)}`;
}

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
  probes?: Partial<ReadinessInputs> | undefined;
  /** Human-readable logs for local development; never in production. */
  prettyLogs?: boolean | undefined;
  /** Use an existing pino-compatible logger instead of creating one (its own redaction applies). */
  logger?: FastifyBaseLogger | undefined;
  /** Override the pino level (defaults to env.LOG_LEVEL). Ignored when `logger` is given. */
  logLevel?: string | undefined;
  rateLimit?: Partial<RateLimitSettings> | undefined;
  /**
   * Storage wiring overrides. Only the sink base URL is overridable: the driver, its root, its
   * ceilings and its secret all come from the validated environment, so a test cannot accidentally
   * select a driver the deployment would refuse.
   */
  storage?: { sinkBaseUrl?: string | undefined } | undefined;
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

/** The `/ready` projection of the storage port: driver and durability, never an endpoint or key. */
export function storageStatusOf(storage: ApiStorage): OptionalStorageStatus {
  if (!storage.configured) return NOT_CONFIGURED;
  return {
    driver: storage.description.driver,
    durable: storage.description.durable,
    ...(storage.description.label === undefined ? {} : { label: storage.description.label }),
  };
}

export async function buildServer(options: BuildServerOptions): Promise<ApiServer> {
  const { env } = options;
  const isProduction = env.NODE_ENV === 'production';
  // Env first (RATE_LIMIT_MAX, default 120), then an explicit option: the API's own test suites pin
  // a huge ceiling so one suite's traffic cannot rate-limit the next assertion.
  const limits: RateLimitSettings = {
    ...DEFAULT_RATE_LIMIT,
    max: env.RATE_LIMIT_MAX,
    ...options.rateLimit,
  };

  const loggerOptions =
    options.logger !== undefined
      ? { loggerInstance: options.logger }
      : {
          logger: {
            level: options.logLevel ?? env.LOG_LEVEL,
            redact: { paths: LOG_REDACT_PATHS, censor: '[Redacted]' },
            serializers: {
              // Fastify's default `req` fields, with the sink token masked out of the URL. A
              // caller-supplied `logger` brings its own serializers, which is why the sink is also
              // careful never to log the token or the key itself.
              req: (request: FastifyRequest) => ({
                method: request.method,
                url: redactSensitiveUrl(request.url),
                host: request.host,
                remoteAddress: request.ip,
                remotePort: request.socket?.remotePort,
              }),
            },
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
    // Fastify's default max param length is 100 characters, which the development upload sink's
    // path parameter exceeds: `PUT /v1/uploads/:token` carries an HMAC token that embeds the object
    // key, so a real token is a few hundred characters and would otherwise be refused by the ROUTER
    // with a bare `414 FST_ERR_MAX_PARAM_LENGTH` before any handler ran. The ceiling still bounds
    // the router's work, and it is well under the 4096 characters `verifySinkToken` accepts.
    // (`routerOptions`, not the top-level `maxParamLength`, which Fastify 5 deprecated.)
    routerOptions: { maxParamLength: MAX_PARAM_LENGTH },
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

    // Object storage, on the ROOT instance (design §7): route modules are plain async plugins
    // without `fastify-plugin`, so a port decorated inside one would be invisible to every other
    // module - including `routes/v1/index.ts`, which has to ask whether the port is non-durable
    // before it registers the upload sink. `resolveApiStorage` never throws: an unusable
    // configuration leaves `storage.configured === false`, the asset routes answer 503 naming it,
    // and the rest of the API is unaffected (design §2.4).
    const storage = resolveApiStorage(env, {
      ...(options.storage?.sinkBaseUrl === undefined
        ? {}
        : { sinkBaseUrl: options.storage.sinkBaseUrl }),
    });
    // The explicit type argument keeps Fastify's `decorate` from distributing over the union.
    app.decorate<ApiStorage>('storage', storage);
    if (storage.configured) {
      app.log.info(
        { driver: storage.description.driver, durable: storage.description.durable },
        storage.description.durable
          ? 'object storage ready'
          : `object storage ready (${storage.description.label ?? 'non-durable'})`,
      );
    } else {
      // Not fatal: STORAGE_DRIVER defaults to `fs`, so refusing to boot would stop a sandbox
      // deployment entirely instead of failing only the routes that need bytes.
      app.log.warn(
        { driver: storage.driver, reason: storage.reason },
        'object storage is not configured; the asset routes will answer 503',
      );
    }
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
    if (isProduction && !env.TRUST_PROXY && process.env['VERCEL'] !== '1') {
      // Without a trusted client-IP source every request keys to the socket peer (through the
      // in-process Next bridge: always 127.0.0.1), so ALL buyers share each bucket - and the tight
      // per-route ceilings (downloads 30/min, credential writes 10/min; THREAT_MODEL T19) turn
      // that into legitimate-traffic 429s the moment two of them act in the same minute. Vercel
      // is exempt: the bridge trusts the platform's x-forwarded-for unconditionally.
      app.log.warn(
        'TRUST_PROXY is not set in production: rate-limit buckets key on the socket peer, so all clients behind a proxy or the Next bridge share one bucket per route. Set TRUST_PROXY to your proxy CIDRs.',
      );
    }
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
    const probes: ReadinessInputs = {
      db: options.probes?.db ?? createDbProbe(db),
      redis: options.probes?.redis ?? redis?.probe,
      // Not a probe: the port either exists or it does not (see readiness.ts).
      storage: options.probes?.storage ?? storageStatusOf(storage),
    };

    await app.register(healthRoutes, { probes });
    await app.register(v1Routes, { env, prefix: API_VERSION_PREFIX });
  } catch (error) {
    if (ownsDb) await db.close().catch(() => undefined);
    throw error;
  }

  return app;
}
