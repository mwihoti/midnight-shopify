/**
 * Versioned API surface. M0 registered `GET /v1/meta` plus the empty `/v1/webhooks` scope; M1 added
 * the account routes (`/v1/auth/*`) and store management (`/v1/stores*`, `/v1/public/stores/:slug`)
 * before the `/v1` freeze. M2 adds the catalogue: products, private assets, the published-only
 * storefront with its cart quote, and - on a non-durable storage driver only - the development
 * upload sink. The full M0-M5 contract (plan section 5) is listed in apps/api/routes.md.
 *
 * Registration ORDER matters here:
 *
 * - every module before `webhookRoutes`, because that scope calls `removeAllContentTypeParsers()`
 *   inside its own encapsulation and is registered last so nothing else is affected;
 * - `uploadSinkRoutes` likewise owns its scope and its own raw-body parser, and is registered ONLY
 *   when the active storage port is non-durable (`fs`/`memory`). Under `s3` the browser PUTs to R2
 *   directly, so the sink route must not exist at all (M2 design §7.3, ADR-0012 decision 3) - and
 *   `app.storage` is readable here only because `buildServer` decorates it on the ROOT instance:
 *   route modules are plain async plugins, so a decoration made inside one would be invisible.
 */
import type { ApiEnv } from '@veilcommerce/config';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import { sinkPortOf } from '../../storage.js';

import { assetRoutes } from './assets.js';
import { authRoutes } from './auth.js';
import { checkoutRoutes } from './checkout.js';
import { credentialRoutes } from './credentials.js';
import { downloadRoutes } from './downloads.js';
import { metaRoutes } from './meta.js';
import { orderRoutes } from './orders.js';
import { paymentAccountRoutes } from './payment-accounts.js';
import { productRoutes } from './products.js';
import { publicCatalogRoutes } from './public-catalog.js';
import { storeRoutes } from './stores.js';
import { uploadSinkRoutes } from './uploads.js';
import { webhookRoutes } from './webhooks.js';

export const API_VERSION_PREFIX = '/v1';

export interface V1Options {
  env: ApiEnv;
}

export const v1Routes: FastifyPluginAsyncZod<V1Options> = async (app, options) => {
  await app.register(metaRoutes, { env: options.env });
  await app.register(authRoutes, { env: options.env, prefix: '/auth' });
  await app.register(storeRoutes);
  await app.register(productRoutes);
  await app.register(assetRoutes);
  await app.register(publicCatalogRoutes);
  await app.register(paymentAccountRoutes);
  await app.register(checkoutRoutes);
  await app.register(orderRoutes);
  await app.register(downloadRoutes);
  await app.register(credentialRoutes);

  const sink = sinkPortOf(app.storage);
  if (sink !== null) {
    await app.register(uploadSinkRoutes, { port: sink });
  }

  await app.register(webhookRoutes, { prefix: '/webhooks' });
};
