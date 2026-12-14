/**
 * Versioned API surface. M0 registered `GET /v1/meta` plus the empty `/v1/webhooks` scope; M1 adds
 * the account routes (`/v1/auth/*`) and store management (`/v1/stores*`, `/v1/public/stores/:slug`)
 * before the `/v1` freeze. The full M1-M5 contract (plan section 5) is listed in apps/api/routes.md.
 */
import type { ApiEnv } from '@veilcommerce/config';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import { authRoutes } from './auth.js';
import { metaRoutes } from './meta.js';
import { storeRoutes } from './stores.js';
import { webhookRoutes } from './webhooks.js';

export const API_VERSION_PREFIX = '/v1';

export interface V1Options {
  env: ApiEnv;
}

export const v1Routes: FastifyPluginAsyncZod<V1Options> = async (app, options) => {
  await app.register(metaRoutes, { env: options.env });
  await app.register(authRoutes, { env: options.env, prefix: '/auth' });
  await app.register(storeRoutes);
  await app.register(webhookRoutes, { prefix: '/webhooks' });
};
