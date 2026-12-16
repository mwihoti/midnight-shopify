/**
 * `/v1/public/downloads/:token` - signed-download redemption (M4 design, docs/M4_DESIGN.md §5).
 *
 *   GET /v1/public/downloads/:token   200 <bytes>   buyer, no auth, no store in the path
 *
 * No `:slug` segment, unlike every other public route: `download_tokens.token_hash` is GLOBALLY
 * unique, so the raw bearer token alone is the full lookup key and resolves its own store - the
 * same way webhook ingress discovers `storeId` from the payment attempt it looks up rather than
 * from the URL.
 *
 * Every failure mode - unknown token, expired, exhausted, or an entitlement that has been revoked
 * (a refund, §6) or an asset that is not `verified` - answers the SAME 404, never a distinguishing
 * message (docs/M3_DESIGN.md §10 deviation 7's "the order id IS the capability" rule, applied to a
 * second bearer-capability resource).
 *
 * Validation and the single-use increment happen in ONE transaction (the repository's `WHERE
 * use_count < max_uses` clause is the actual concurrency guard, not this route's prior read); the
 * potentially large object read is done OUTSIDE that transaction so a slow or failing stream never
 * holds a database connection for the download's duration (§5 step 4).
 */
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';

import {
  downloadTokensRepository,
  entitlementsRepository,
  withServiceScope,
} from '@veilcommerce/db';
import { AppError } from '@veilcommerce/shared';
import { isStorageError } from '@veilcommerce/storage';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireStoragePort } from '../../storage.js';

const downloadParamsSchema = z.object({ token: z.string().min(1).max(256) });

/** Same body for an unknown token, an expired/exhausted one, a revoked entitlement, or a missing asset. */
function downloadNotFound(): AppError {
  return new AppError('NOT_FOUND', 'download link not found');
}

export const downloadRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/public/downloads/:token',
    { schema: { params: downloadParamsSchema } },
    async (request, reply) => {
      const asset = await withServiceScope(app.db, async (scope) => {
        const tokenRow = await downloadTokensRepository.getUsableByToken(
          scope,
          request.params.token,
        );
        if (!tokenRow) return null;

        const [entitlement] = await entitlementsRepository.listByIds(scope, tokenRow.storeId, [
          tokenRow.entitlementId,
        ]);
        if (!entitlement || entitlement.state !== 'active') return null;

        const resolved = await entitlementsRepository.resolveSoldAsset(
          scope,
          tokenRow.storeId,
          entitlement.orderItemId,
        );
        if (!resolved || resolved.state !== 'verified') return null;

        const used = await downloadTokensRepository.recordUse(scope, tokenRow.storeId, tokenRow.id);
        if (!used) return null;
