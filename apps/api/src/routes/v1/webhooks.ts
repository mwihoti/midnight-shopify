/**
 * /v1/webhooks/* scope - payment provider ingress (plan section 6, step 3).
 *
 * M0 registers the SCOPE ONLY: raw-body preservation and the stricter rate-limit policy that
 * every webhook handler must opt into. No handler exists yet.
 *
 * M3 adds `POST /:provider/:accountRef` here. The handler must, in this order:
 *   1. look up the payment account by (provider, accountRef) and its signing secret reference;
 *   2. call `adapter.verifyWebhook(request.rawBody, headers, accountRef)` on the raw bytes
 *      (signature, account scope, timestamp / replay window);
 *   3. durably store the event id in webhook_events (unique provider+account+event_id) BEFORE
 *      acknowledging with 2xx; duplicates return 2xx without side effects;
 *   4. never fulfil from the webhook alone - fetch authoritative invoice state when required.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import { useRawBody } from '../../plugins/raw-body.js';

/**
 * Per-route rate limit for webhook handlers. Providers retry aggressively, so the ceiling is
 * higher than the global default but keyed by source address; M3 handlers attach it via
 * `config: { rateLimit: WEBHOOK_RATE_LIMIT }`.
 */
export const WEBHOOK_RATE_LIMIT = { max: 600, timeWindow: '1 minute' } as const;

export const webhookRoutes: FastifyPluginAsyncZod = async (app) => {
  // Replace JSON/text parsers with a Buffer parser for everything under this prefix.
  useRawBody(app);

  // Handlers arrive in M3. Until then any request below /v1/webhooks falls through to the
  // standard 404 envelope; nothing here acknowledges a provider event.
};
