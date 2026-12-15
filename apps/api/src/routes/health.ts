/**
 * Liveness and readiness.
 *
 * - GET /health : liveness only. Answers 200 as long as the event loop serves requests; it never
 *                touches dependencies so orchestrators do not restart a pod because Postgres is slow.
 * - GET /ready  : readiness. Probes PostgreSQL (shared handle, app role) and Redis when configured
 *                (with a timeout each) and reports the @fastify/under-pressure state, plus a static
 *                description of the storage port. 200 when everything is ok, 503 otherwise, always
 *                with per-dependency detail. Without REDIS_URL the Redis check reads
 *                `"not-configured"` and does not degrade the result; `checks.storage` follows the
 *                same shape and is REPORTED but never scored (see `readiness.ts`).
 *
 * These zod schemas are the serializer, so a field that is not declared here cannot reach a client
 * even when `runReadiness` computes it. Keep them in step with `ReadinessReport`.
 */
import { storageDriverSchema } from '@veilcommerce/config';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import {
  NOT_CONFIGURED,
  type ReadinessInputs,
  type StorageStatus,
  runReadiness,
} from '../readiness.js';
import { SERVICE_NAME, SERVICE_VERSION } from '../version.js';

const dependencyStatusSchema = z.object({
  status: z.enum(['ok', 'error']),
  latencyMs: z.number().int().nonnegative(),
  error: z.string().optional(),
});

/**
 * The storage port as `/ready` describes it: the driver id, whether its bytes survive a restart and
 * the non-durable label. Never a bucket, an endpoint, a key or a token - M2 design §2.5 keeps those
 * out of every log and every response.
 *
 * `driver` reuses `storageDriverSchema`, the very parser `STORAGE_DRIVER` goes through, rather than
 * repeating the three literals: a driver added to `STORAGE_DRIVERS` then reaches this response
 * automatically instead of being silently dropped by the serializer.
 */
const storageStatusSchema = z.object({
  driver: storageDriverSchema,
  durable: z.boolean(),
  label: z.string().optional(),
}) satisfies z.ZodType<StorageStatus>;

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
    /**
     * Reported, NEVER scored: `runReadiness` leaves `storage` out of its `healthy` expression, so
     * neither `"not-configured"` nor a non-durable driver can make `/ready` answer 503. The `fs`
     * driver is the documented local-development default (ADR-0012), not a degraded state; an
     * unusable configuration fails the asset routes with a 503 of their own (M2 design §2.4).
     */
    storage: z.union([storageStatusSchema, z.literal(NOT_CONFIGURED)]),
    process: z.object({ status: z.enum(['ok', 'error']), underPressure: z.boolean() }),
  }),
});

export interface HealthRoutesOptions {
  /**
   * `ReadinessInputs`, not `ReadinessProbes`: `checks.storage` is a static description rather than a
   * callable, and declaring the narrower type here is what previously let the serializer drop it.
   */
  probes: ReadinessInputs;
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
