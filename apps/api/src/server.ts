/**
 * Fastify server factory.
 *
 * `buildServer()` validates the environment first (aggregated, readable failure), then assembles
 * a production-shaped instance: structured logging with secret redaction, request ids, security
 * headers, CORS locked to APP_BASE_URL, rate limiting, overload protection, proxy trust driven by
 * TRUST_PROXY (default off) and Zod-validated routes. It binds no port, so tests `inject()` against it.
 */
import { randomUUID } from 'node:crypto';

import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import sensible from '@fastify/sensible';
import underPressure from '@fastify/under-pressure';
import { type EnvSource, loadServerEnv, type ServerEnv } from '@veilcommerce/config';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';

import { createErrorHandler, notFoundHandler } from './errors.js';
import type { ReadinessProbes } from './readiness.js';
import { healthRoutes } from './routes/health.js';
import { API_VERSION_PREFIX, v1Routes } from './routes/v1/index.js';

export interface RateLimitSettings {
  max: number;
  timeWindow: string | number;
}

/** Global default; webhooks use the stricter per-route policy in routes/v1/webhooks.ts. */
export const DEFAULT_RATE_LIMIT: RateLimitSettings = { max: 120, timeWindow: '1 minute' };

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
  /** Already-validated environment. When omitted, `source` (default process.env) is validated. */
  env?: ServerEnv | undefined;
  source?: EnvSource | undefined;
  /** Dependency probes for GET /ready. Required; use `createInfraProbes` in production. */
  probes: ReadinessProbes;
  /** Override the pino level (defaults to env.LOG_LEVEL). */
  logLevel?: string | undefined;
  /** Human-readable logs for local development; never in production. */
  prettyLogs?: boolean | undefined;
  rateLimit?: Partial<RateLimitSettings> | undefined;
}

export type ApiServer = FastifyInstance & { env: ServerEnv };

export async function buildServer(options: BuildServerOptions): Promise<ApiServer> {
  // Fail fast: EnvValidationError lists every problem; ProductionMoneyGuardError refuses mainnet
  // or live payment settings outside an explicitly armed production deployment.
  const env = options.env ?? loadServerEnv(options.source ?? process.env);
  const isProduction = env.NODE_ENV === 'production';
  const limits = { ...DEFAULT_RATE_LIMIT, ...options.rateLimit };

  const app = Fastify({
    logger: {
      level: options.logLevel ?? env.LOG_LEVEL,
      redact: { paths: LOG_REDACT_PATHS, censor: '[Redacted]' },
      ...(options.prettyLogs && !isProduction
        ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
        : {}),
    },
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

  app.setErrorHandler(createErrorHandler({ exposeInternalErrors: !isProduction }));
  // Rate-limit unknown routes too so scanners cannot bypass the limiter with 404s.
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, notFoundHandler);

  await app.register(healthRoutes, { probes: options.probes });
  await app.register(v1Routes, { env, prefix: API_VERSION_PREFIX });

  app.decorate('env', env);
  return app as ApiServer;
}
