/**
 * Private asset routes - the upload intent / verify / quarantine surface of M2 design §3 and §7.1.
 *
 *   GET    /v1/stores/:id/products/:productId/assets                   200 { items: ProductAssetDto[] }
 *   POST   /v1/stores/:id/products/:productId/assets/upload-intent     201 { asset, intent }
 *   POST   /v1/stores/:id/products/:productId/assets/:assetId/complete 200 ProductAssetDto
 *   DELETE /v1/stores/:id/products/:productId/assets/:assetId          204 (pending/quarantined only)
 *
 * Rules this module exists to enforce:
 *
 * - **No byte path.** `upload-intent` hands the browser a URL produced by `@veilcommerce/storage`;
 *   the bytes go to R2 (`s3`) or to the API's own dev-only sink (`fs`/`memory`), never through a
 *   route body. `complete` reads the stored object back SERVER-SIDE to hash and sniff it. No
 *   response schema here declares `objectKey`, which is the enforcement point (design §7.6).
 * - **The store id in the path is a selector, never authority.** It is re-resolved through
 *   `withUserScope -> storesRepository.getForUser`, and only the returned `store.id` opens a
 *   `withStoreScope`. A store the caller cannot see is `404`, byte-identical to a missing one.
 * - **`nextVersion` and `createPending` run in ONE transaction**, in that order: the `FOR UPDATE`
 *   row lock on the product only serialises concurrent intents while that transaction is open
 *   (design §3.2).
 * - **`complete` performs design §3.4 steps 1-5 in order** and streams the bytes exactly ONCE,
 *   computing SHA-256 and capturing the first 64 bytes for the sniffer, aborting as soon as the
 *   stream passes the ceiling so a liar in `content-length` cannot force an unbounded read. Any
 *   failure DELETES the stored object and records `quarantined` with a machine-readable reason.
 * - **Storage absent is `503`, not a 500** (design §2.4): the rest of the API keeps working.
 */
import { createHash, randomUUID } from 'node:crypto';

import {
  type DbHandle,
  isManagerRole,
  type ProductAssetRow,
  productAssetsRepository,
  productsRepository,
  storesRepository,
  type StoreWithRole,
  withStoreScope,
  withUserScope,
} from '@veilcommerce/db';
import { AppError, assetUploadIntentBodySchema, uuidSchema } from '@veilcommerce/shared';
import {
  buildAssetObjectKey,
  checkSignature,
  createUtf8StreamValidator,
  isStorageError,
  type QuarantineReason,
  requiresUtf8,
  SIGNATURE_SAMPLE_BYTES,
  type StoragePort,
} from '@veilcommerce/storage';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import { productAssetDtoSchema, productAssetListSchema, toProductAssetDto } from '../../lib/dto.js';
import { requireUser } from '../../plugins/session.js';
import { requireStoragePort } from '../../storage.js';

import { productNotFound } from './products.js';
import { storeNotFound } from './stores.js';

/**
 * Issuing an intent allocates a version number and writes a `pending` row, so it is cheaper to
 * limit than to clean up (design §7.5). `config: { rateLimit }`, never `schema`.
 */
export const UPLOAD_INTENT_RATE_LIMIT = { max: 30, timeWindow: '1 minute' } as const;

/** How long an upload intent stays usable. Mirrors the port's own default (design §3.3). */
export const UPLOAD_INTENT_TTL_SECONDS = 900;

const isoDate = z.string();

const productParamsSchema = z.object({ id: uuidSchema, productId: uuidSchema });
const assetParamsSchema = productParamsSchema.extend({ assetId: uuidSchema });

// The merchant asset projection (`productAssetDtoSchema` / `toProductAssetDto`) lives in
// `lib/dto.ts` with every other response schema. `objectKey` is absent from it BY CONSTRUCTION: the
// zod serializer drops anything the schema does not declare, so never declaring it is the guarantee
// (design §7.6), and `sizeBytes` crosses the wire as a decimal string because the column is a
// `bigint` that `JSON.stringify` would throw on.

/**
 * What the browser needs to PUT the bytes, straight from `StoragePort.createUploadIntent`. `url`
 * is a credential (an `s3` presigned URL, or a sink token): it goes to the merchant's own browser
 * and is never logged (THREAT_MODEL T17, see `LOG_REDACT_PATHS`).
 */
export const uploadIntentSchema = z.object({
  method: z.literal('PUT'),
  url: z.string(),
  headers: z.record(z.string(), z.string()),
  expiresAt: isoDate,
  maxBytes: z.number().int().positive(),
});

export const uploadIntentResponseSchema = z.object({
  asset: productAssetDtoSchema,
  intent: uploadIntentSchema,
});

/** Same body for a missing asset, another tenant's asset and an asset of an invisible product. */
export function assetNotFound(): AppError {
  return new AppError('NOT_FOUND', 'asset not found');
}

/**
 * The one deliberate use of `TENANT_SCOPE_VIOLATION` (routes.md promised it for "M2+" store-scope
 * mismatches). It is raised only when the asset IS visible to this store scope but hangs off a
 * different product than the path names - a mismatch inside one tenant, so naming it leaks nothing
 * across tenants. Anything invisible is still a byte-identical 404.
 */
export function assetProductMismatch(): AppError {
  return new AppError('TENANT_SCOPE_VIOLATION', 'asset does not belong to this product', {
    details: { reason: 'product_mismatch' },
  });
}

/** Re-resolve the path's store under the caller's own scope. `null` is never leaked as 403. */
async function resolveStore(db: DbHandle, userId: string, storeId: string): Promise<StoreWithRole> {
  const store = await withUserScope(db, userId, (scope) =>
    storesRepository.getForUser(scope, storeId),
  );
  if (!store) throw storeNotFound();
  return store;
}

/**
 * Mutating an asset is a manager action: a `member` can read the catalogue but cannot upload,
 * verify or remove merchant files. 403 is only ever reached by a caller who can see the store.
 */
function requireManager(store: StoreWithRole): void {
  if (!isManagerRole(store.role)) {
    throw new AppError('FORBIDDEN', 'only an organisation owner or admin can manage files', {
      details: { reason: 'manager_role_required', role: store.role },
    });
  }
}

/**
 * The byte ceiling that applies to THIS deployment's uploads: `MAX_ASSET_BYTES`, further reduced to
 * `MAX_SINK_UPLOAD_BYTES` whenever the bytes travel through the development sink, because that is
 * the ceiling the intent was minted with (design §3.5).
 */
export function assetByteCeiling(
  port: StoragePort,
  env: { MAX_ASSET_BYTES: number; MAX_SINK_UPLOAD_BYTES: number },
): number {
  return port.durable
    ? env.MAX_ASSET_BYTES
    : Math.min(env.MAX_ASSET_BYTES, env.MAX_SINK_UPLOAD_BYTES);
}

interface ScanSuccess {
  readonly outcome: 'scanned';
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly sample: Uint8Array;
  readonly utf8: boolean;
}

type ScanResult = ScanSuccess | { readonly outcome: 'failed'; readonly reason: QuarantineReason };

/**
 * Design §3.4 step 3: ONE pass over the stored bytes computing SHA-256 and keeping the first
 * {@link SIGNATURE_SAMPLE_BYTES} bytes, aborting as soon as the ceiling is passed. The abort is the
 * point: without it a `content-length` that lied (or an object written out of band) could force an
 * unbounded read on a function with a memory limit.
 */
export async function scanStoredObject(
  port: StoragePort,
  key: string,
  ceiling: number,
  contentType: string,
): Promise<ScanResult> {
  let stream: ReadableStream<Uint8Array>;
  try {
    stream = await port.read(key);
  } catch (error) {
    if (isStorageError(error, 'object_not_found'))
      return { outcome: 'failed', reason: 'object_missing' };
    if (isStorageError(error, 'object_too_large'))
      return { outcome: 'failed', reason: 'too_large' };
    throw error;
  }

  const reader = stream.getReader();
  const hash = createHash('sha256');
  const utf8Validator = requiresUtf8(contentType) ? createUtf8StreamValidator() : null;
  const sample = new Uint8Array(SIGNATURE_SAMPLE_BYTES);
  let sampleLength = 0;
  let sizeBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      sizeBytes += value.byteLength;
      if (sizeBytes > ceiling) {
        return { outcome: 'failed', reason: 'too_large' };
      }
      hash.update(value);
      if (utf8Validator !== null && !utf8Validator.push(value)) {
        return { outcome: 'failed', reason: 'not_utf8' };
      }
      if (sampleLength < SIGNATURE_SAMPLE_BYTES) {
        const take = Math.min(SIGNATURE_SAMPLE_BYTES - sampleLength, value.byteLength);
        sample.set(value.subarray(0, take), sampleLength);
        sampleLength += take;
      }
    }
  } catch (error) {
    // `read()` wraps the source in a ceiling of its own, so an oversized object can also surface here.
    if (isStorageError(error, 'object_too_large'))
      return { outcome: 'failed', reason: 'too_large' };
    if (isStorageError(error, 'object_not_found'))
      return { outcome: 'failed', reason: 'object_missing' };
    throw error;
  } finally {
    // Cancel rather than only release: an aborted scan must not leave the file handle open.
    await reader.cancel().catch(() => undefined);
  }

  return {
    outcome: 'scanned',
    sizeBytes,
    sha256: hash.digest('hex'),
    sample: sample.subarray(0, sampleLength),
    utf8: utf8Validator === null ? true : utf8Validator.finish(),
  };
}

export const assetRoutes: FastifyPluginAsyncZod = async (app) => {
  /**
   * Delete the stored object, mark the row `quarantined` with a machine-readable reason and RETURN
   * the `422` of design §7.5 for the caller to throw (`throw await quarantine(...)`, so the compiler
   * sees the handler stop there). The object is removed FIRST: a row we failed to update is a
   * visible inconsistency, bytes we failed to delete are a private-bucket leak.
   */
  async function quarantine(
    request: FastifyRequest,
    port: StoragePort,
    store: StoreWithRole,
    asset: ProductAssetRow,
    userId: string,
    reason: QuarantineReason,
  ): Promise<AppError> {
    try {
      await port.delete(asset.objectKey);
    } catch (error) {
      // Never log the key itself (THREAT_MODEL T17); the asset id is enough to find the row.
      request.log.error(
        { assetId: asset.id, err: error instanceof Error ? error.name : 'unknown' },
        'could not delete a quarantined object',
      );
    }
    await withStoreScope(app.db, store.id, (scope) =>
      productAssetsRepository.markQuarantined(scope, asset.id, reason, { userId }),
    );
    request.log.warn(
      { storeId: store.id, productId: asset.productId, assetId: asset.id, reason },
      'asset quarantined',
    );
    return new AppError('UNPROCESSABLE', 'the uploaded file failed verification', {
      details: { reason, field: 'file', state: 'quarantined' },
    });
  }

  app.get(
    '/stores/:id/products/:productId/assets',
    { schema: { params: productParamsSchema, response: { 200: productAssetListSchema } } },
    async (request) => {
      const { id: userId } = requireUser(request);
      // Reading the list needs no storage port: the rows are database state, and §2.4 only requires
      // the routes that touch bytes to fail when storage is unconfigured.
      const store = await resolveStore(app.db, userId, request.params.id);
      const items = await withStoreScope(app.db, store.id, async (scope) => {
        // An unknown product and a product with no files would both be an empty list, so the
        // product's visibility is established first: invisible is a 404, not `{ items: [] }`.
        const product = await productsRepository.getById(scope, request.params.productId);
        if (product === null) return null;
        return productAssetsRepository.listForProduct(scope, request.params.productId);
      });
      if (items === null) throw productNotFound();
      return { items: items.map(toProductAssetDto) };
    },
  );

  app.post(
    '/stores/:id/products/:productId/assets/upload-intent',
    {
      config: { rateLimit: UPLOAD_INTENT_RATE_LIMIT },
      schema: {
        params: productParamsSchema,
        body: assetUploadIntentBodySchema,
        response: { 201: uploadIntentResponseSchema },
      },
    },
    async (request, reply) => {
      const { id: userId } = requireUser(request);
      // Authorisation BEFORE capability: a caller who cannot see this store must get the
      // byte-identical 404, never a 503 that confirms the store exists and only storage is missing.
      // Order is identity (401) -> visibility (404) -> role (403) -> capability (503).
      const store = await resolveStore(app.db, userId, request.params.id);
      requireManager(store);
      const port = requireStoragePort(app.storage);

      const { fileName, contentType, sizeBytes } = request.body;
      const ceiling = assetByteCeiling(port, app.env);
      if (sizeBytes > ceiling) {
        throw new AppError('PAYLOAD_TOO_LARGE', `a file may be at most ${ceiling} bytes`, {
          details: { field: 'sizeBytes', maxBytes: ceiling },
        });
      }

      /**
       * Upload id for the object key. It is NOT `product_assets.id`: `createPending` lets Postgres
       * mint the row id and the key has to be fixed before the insert, so a fresh UUID is generated
       * here. Both are server-derived and random, so design §3.1's property - the key is
       * collision-free across tenants - still holds. See the follow-up in docs: accepting an
       * explicit id in `NewPendingAssetInput` would let the two coincide.
       */
      const uploadId = randomUUID();
      const productId = request.params.productId;

      const created = await withStoreScope(app.db, store.id, async (scope) => {
        // Same transaction, this order: the FOR UPDATE lock `nextVersion` takes on the product only
        // serialises concurrent intents while this transaction is open (design §3.2).
        const version = await productAssetsRepository.nextVersion(scope, productId);
        if (version === null) return null;
        const objectKey = buildAssetObjectKey({
          storeId: store.id,
          productId,
          assetId: uploadId,
          version,
          fileName,
        });
        return productAssetsRepository.createPending(
          scope,
          {
            productId,
            objectKey,
            version,
            fileName,
            contentType,
            intentExpiresAt: new Date(Date.now() + UPLOAD_INTENT_TTL_SECONDS * 1000),
          },
          { userId },
        );
      });
      if (created === null) throw productNotFound();

      const intent = await port.createUploadIntent({
        key: created.objectKey,
        contentType,
        sizeBytes,
        expiresInSeconds: UPLOAD_INTENT_TTL_SECONDS,
      });

      // Deliberately no `url` and no key in the log line (THREAT_MODEL T17).
      request.log.info(
        {
          userId,
          storeId: store.id,
          productId,
          assetId: created.id,
          version: created.version,
          driver: port.driver,
        },
        'asset upload intent issued',
      );

      return reply.status(201).send({
        asset: toProductAssetDto(created),
        intent: {
          method: intent.method,
          url: intent.url,
          headers: intent.headers,
          expiresAt: intent.expiresAt.toISOString(),
          maxBytes: intent.maxBytes,
        },
      });
    },
  );

  app.post(
    '/stores/:id/products/:productId/assets/:assetId/complete',
    { schema: { params: assetParamsSchema, response: { 200: productAssetDtoSchema } } },
    async (request) => {
      const { id: userId } = requireUser(request);
      // Authorisation before capability; see the upload-intent handler above for the ordering rule.
      const store = await resolveStore(app.db, userId, request.params.id);
      requireManager(store);
      const port = requireStoragePort(app.storage);

      // Step 1: load the row under the store scope. Any state other than `pending` is a 409.
      const asset = await withStoreScope(app.db, store.id, (scope) =>
        productAssetsRepository.getById(scope, request.params.assetId),
      );
      if (!asset) throw assetNotFound();
      if (asset.productId !== request.params.productId) throw assetProductMismatch();
      if (asset.state !== 'pending') {
        throw new AppError(
          'INVALID_STATE_TRANSITION',
          `a ${asset.state} upload cannot be completed again`,
          { details: { field: 'state', from: asset.state, to: 'verified' } },
        );
      }

      const ceiling = assetByteCeiling(port, app.env);

      // Step 2: head the object. Absent is a 409 (nothing was uploaded); oversized is a quarantine.
      const head = await port.head(asset.objectKey);
      if (head === null) {
        throw new AppError('INVALID_STATE_TRANSITION', 'no uploaded bytes found for this file', {
          details: { field: 'state', reason: 'object_missing', from: asset.state },
        });
      }
      if (head.sizeBytes > ceiling) {
        throw await quarantine(request, port, store, asset, userId, 'too_large');
      }

      // Step 3 + 4: one pass over the bytes (hash + 64-byte sample), then the signature check.
      const scan = await scanStoredObject(port, asset.objectKey, ceiling, asset.contentType);
      if (scan.outcome === 'failed') {
        throw await quarantine(request, port, store, asset, userId, scan.reason);
      }
      const signature = checkSignature(asset.contentType, scan.sample);
      if (!signature.ok) {
        throw await quarantine(request, port, store, asset, userId, signature.reason);
      }
      // `checkSignature` only validated the 64-byte sample in streaming mode; the WHOLE body of a
      // text asset still has to decode, which is what the one-pass validator answers here.
      if (!scan.utf8) {
        throw await quarantine(request, port, store, asset, userId, 'not_utf8');
      }

      // Step 5: persist the measured size and the hash the SERVER computed, and audit it.
      const verified = await withStoreScope(app.db, store.id, (scope) =>
        productAssetsRepository.markVerified(
          scope,
          asset.id,
          {
            contentHash: scan.sha256,
            sizeBytes: BigInt(scan.sizeBytes),
            contentType: asset.contentType,
          },
          { userId },
        ),
      );
      if (!verified) throw assetNotFound();
      request.log.info(
        {
          userId,
          storeId: store.id,
          productId: asset.productId,
          assetId: asset.id,
          version: asset.version,
          sizeBytes: scan.sizeBytes,
        },
        'asset verified',
      );
      return toProductAssetDto(verified);
    },
  );

  app.delete(
    '/stores/:id/products/:productId/assets/:assetId',
    { schema: { params: assetParamsSchema } },
    async (request, reply) => {
      const { id: userId } = requireUser(request);
      // Authorisation before capability; see the upload-intent handler above for the ordering rule.
      const store = await resolveStore(app.db, userId, request.params.id);
      requireManager(store);
      const port = requireStoragePort(app.storage);

      const asset = await withStoreScope(app.db, store.id, (scope) =>
        productAssetsRepository.getById(scope, request.params.assetId),
      );
      if (!asset) throw assetNotFound();
      if (asset.productId !== request.params.productId) throw assetProductMismatch();

      // `deleteById` refuses a `verified` row with 409 INVALID_STATE_TRANSITION; a sold version is
      // frozen by `order_items.asset_version` and may only be superseded.
      const removed = await withStoreScope(app.db, store.id, (scope) =>
        productAssetsRepository.deleteById(scope, asset.id, { userId }),
      );
      if (!removed) throw assetNotFound();

      // The row is gone, so the object would otherwise be unreachable: delete it too. A failure is
      // logged (without the key) and left to the M6 orphan sweep rather than failing the request.
      try {
        await port.delete(asset.objectKey);
      } catch (error) {
        request.log.error(
          { assetId: asset.id, err: error instanceof Error ? error.name : 'unknown' },
          'could not delete the stored object of a removed asset',
        );
      }
      request.log.info(
        { userId, storeId: store.id, productId: asset.productId, assetId: asset.id },
        'asset deleted',
      );
      return reply.status(204).send();
    },
  );
};
