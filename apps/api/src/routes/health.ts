/**
 * Liveness and readiness.
 *
 * - GET /health : liveness only. Answers 200 as long as the event loop serves requests; it never
 *                touches dependencies so orchestrators do not restart a pod because Postgres is slow.
 * - GET /ready  : readiness. Probes PostgreSQL (shared handle, app role) and Redis when configured
 *                (with a timeout each) and reports the @fastify/under-pressure state. 200 when
 *                everything is ok, 503 otherwise, always with per-dependency detail. Without
 *                REDIS_URL the Redis check reads `"not-configured"` and does not degrade the result.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { NOT_CONFIGURED, type ReadinessProbes, runReadiness } from '../readiness.js';
import { SERVICE_NAME, SERVICE_VERSION } from '../version.js';

const dependencyStatusSchema = z.object({
  status: z.enum(['ok', 'error']),
  latencyMs: z.number().int().nonnegative(),
  error: z.string().optional(),
});

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal(SERVICE_NAME),
  version: z.string(),
  uptimeSeconds: z.number().int().nonnegative(),
});

export const readinessResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  checks: z.object({
    db: dependencyStatusSchema,
    redis: z.union([dependencyStatusSchema, z.literal(NOT_CONFIGURED)]),
    process: z.object({ status: z.enum(['ok', 'error']), underPressure: z.boolean() }),
  }),
});

export interface HealthRoutesOptions {
  probes: ReadinessProbes;
}

export const healthRoutes: FastifyPluginAsyncZod<HealthRoutesOptions> = async (app, options) => {
  app.get('/health', { schema: { response: { 200: healthResponseSchema } } }, async () => ({
    status: 'ok' as const,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    uptimeSeconds: Math.floor(process.uptime()),
  }));

  app.get(
    '/ready',
    { schema: { response: { 200: readinessResponseSchema, 503: readinessResponseSchema } } },
    async (_request, reply) => {
      const underPressure =
        typeof app.isUnderPressure === 'function' ? app.isUnderPressure() : false;
      const report = await runReadiness(options.probes, underPressure);
      return reply.status(report.status === 'ok' ? 200 : 503).send(report);
    },
  );
};
