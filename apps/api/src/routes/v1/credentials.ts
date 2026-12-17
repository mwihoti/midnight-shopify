/**
 * Buyer-facing Midnight privacy credential claim (M5 design, docs/M5_DESIGN.md §5; plan section 6
 * step 7: "Optional Midnight credential claim is separate from order delivery; payment success
 * does not depend on wallet installation or proof-server uptime").
 *
 *   POST /v1/public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-claim
 *     200 PrivacyCredentialDto   buyer, no session
 *
 * Nested under the order path (not the plan's illustrative bare `/entitlements/:id/credential-
 * claim`) so the order id doubles as the capability every other buyer-facing order/download route
 * already relies on (docs/M3_DESIGN.md §10 deviation 7): knowing an entitlement id alone is not
 * enough, the caller must also know the order it came from. Every failure mode - unknown store,
 * unknown order, an entitlement that is not this order's, or one that is not `active` - answers
 * the SAME 404, never a distinguishing message, exactly like `routes/v1/downloads.ts`.
 *
 * Idempotent per entitlement (`privacy_credentials_entitlement_id_unique`,
 * `privacyCredentialsRepository.claimForEntitlement`): claiming twice returns the SAME row: the
 * FIRST commitment submitted wins, and only the first claim enqueues the `issue_credential` job.
 *
 * `commitment` crosses the wire as 32-byte hex, computed entirely on the buyer's device from a
 * holder secret this platform never sees (plan section 7) - there is no web UI that computes it
 * yet (docs/M5_DESIGN.md §6: deferred, the same WASM-bundling blocker the M0 spike flagged for
 * Next.js + ledger WASM). This route exists so that UI can be built later without any API change.
 */
import {
  entitlementsRepository,
  ordersRepository,
  privacyCredentialsRepository,
  withServiceScope,
} from '@veilcommerce/db';
import { AppError, uuidSchema } from '@veilcommerce/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { privacyCredentialDtoSchema, toPrivacyCredentialDto } from '../../lib/dto.js';
import { resolvePublishedStore } from './public-catalog.js';

const claimParamsSchema = z.object({
  slug: z.string().min(1).max(128),
  orderId: uuidSchema,
  entitlementId: uuidSchema,
});

const claimBodySchema = z.object({
  /** 32-byte commitment, hex-encoded, with or without a 0x prefix. */
  commitment: z
    .string()
    .trim()
    .regex(/^(?:0x)?[0-9a-f]{64}$/i, 'commitment must be a 32-byte (64 hex character) string'),
});

/** Same body for an unknown store/order, another order's entitlement, or a revoked one. */
function credentialClaimNotFound(): AppError {
  return new AppError('NOT_FOUND', 'entitlement not found');
}

export const credentialRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-claim',
    {
      schema: {
        params: claimParamsSchema,
        body: claimBodySchema,
        response: { 200: privacyCredentialDtoSchema },
      },
    },
    async (request) => {
      const store = await resolvePublishedStore(app.db, request.params.slug);
      const row = await withServiceScope(app.db, async (scope) => {
        const order = await ordersRepository.getPublic(scope, store.id, request.params.orderId);
        if (!order) return null;
        const items = await ordersRepository.getItemsForOrder(scope, order.id, store.id);
        const entitlements = await entitlementsRepository.listByOrderItemIds(
          scope,
          store.id,
          items.map((item) => item.id),
        );
        const entitlement = entitlements.find((item) => item.id === request.params.entitlementId);
        if (!entitlement || entitlement.state !== 'active') return null;
        return privacyCredentialsRepository.claimForEntitlement(
          scope,
          store.id,
          entitlement.id,
          request.body.commitment.replace(/^0x/i, '').toLowerCase(),
        );
      });
      if (!row) throw credentialClaimNotFound();
      return toPrivacyCredentialDto(row);
    },
  );
};
