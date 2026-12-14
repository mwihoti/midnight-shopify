/**
 * GET /v1/meta - the business-agnostic v1 route that has existed since M0.
 *
 * Lets the web app and operators confirm which build, environment and Midnight network the API
 * is talking to, and whether payments are running on the visibly labelled SIMULATION adapter.
 */
import type { ApiEnv } from '@veilcommerce/config';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { SERVICE_VERSION } from '../../version.js';

export const metaResponseSchema = z.object({
  version: z.string(),
  environment: z.enum(['local', 'sandbox', 'production']),
  midnightNetworkId: z.string(),
  /** true when PAYMENT_PROVIDER=fake, i.e. no real money can move through this deployment. */
  simulation: z.boolean(),
});

export type MetaResponse = z.infer<typeof metaResponseSchema>;

export function buildMeta(
  env: Pick<ApiEnv, 'APP_ENV' | 'MIDNIGHT_NETWORK_ID' | 'PAYMENT_PROVIDER'>,
): MetaResponse {
  return {
    version: SERVICE_VERSION,
    environment: env.APP_ENV,
    midnightNetworkId: env.MIDNIGHT_NETWORK_ID,
    simulation: env.PAYMENT_PROVIDER === 'fake',
  };
}

export interface MetaRouteOptions {
  env: ApiEnv;
}

export const metaRoutes: FastifyPluginAsyncZod<MetaRouteOptions> = async (app, options) => {
  app.get('/meta', { schema: { response: { 200: metaResponseSchema } } }, async () =>
    buildMeta(options.env),
  );
};
