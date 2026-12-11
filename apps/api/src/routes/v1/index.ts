/**
 * Versioned API surface. M0 registers ONLY `GET /v1/meta` plus the empty `/v1/webhooks` scope.
 * The full M1-M5 contract (plan section 5) is listed in apps/api/routes.md.
 */
import type { ServerEnv } from '@veilcommerce/config';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import { metaRoutes } from './meta.js';
import { webhookRoutes } from './webhooks.js';

export const API_VERSION_PREFIX = '/v1';

export interface V1Options {
  env: ServerEnv;
}

export const v1Routes: FastifyPluginAsyncZod<V1Options> = async (app, options) => {
  await app.register(metaRoutes, { env: options.env });
  await app.register(webhookRoutes, { prefix: '/webhooks' });
};
