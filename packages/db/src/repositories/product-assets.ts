/**
 * Product-asset repository: the upload quarantine state machine (M2, docs/M2_DESIGN.md sections 3
 * and 5.3; ADR-0012).
 *
 *   pending --markVerified--> verified        (bytes read back, size and signature matched)
 *         \--markQuarantined--> quarantined   (object deleted from storage, row kept with a reason)
 *
 * There is no transition out of `quarantined` in M2, and a `verified` version is immutable -
 * re-uploading produces a NEW version, never a mutation.
 *
 * Every function here is MERCHANT-FACING and takes a `StoreScope`; the dashboard legitimately sees
 * everything, `object_key` and `content_hash` included. `object_key` still never leaves the package:
 * the API must not declare it in any response schema.
 *
 * There is deliberately NO buyer-facing projection in this file. The storefront cannot read this
 * table at all - the RESTRICTIVE `product_assets_not_public_catalog` policy (drizzle/0006) removes
 * it from every `withPublicStoreScope` transaction - and the three columns a buyer may see come from
 * `publicCatalogRepository.listPublishedAssetMetadata`, which goes through the SECURITY DEFINER
 * projection `veilcommerce_published_asset_metadata` under the PUBLIC store scope (M2_DESIGN section
 * 5.2.1). A tenant-scoped `listVerifiedPublicMetadata(scope: StoreScope, productId)` existed briefly
 * and was deleted: its only possible caller was a public route, and such a route would have had to
 * hold a full tenant scope - every draft product and every object key - to use it. Nothing needs a
 * three-column view of this table under a store scope, so keeping one would only have been a loaded
 * gun pointed at the restrictive policy.
 *
 * Every function takes the tenant from `scope.storeId`; there is no `storeId` parameter.
 */
import { AppError } from '@veilcommerce/shared';
import { and, asc, eq, ne, sql } from 'drizzle-orm';

import type { StoreScope } from '../client.js';
import { type ASSET_STATES, productAssets, products } from '../schema/index.js';
import { type AuditActor, auditEventsRepository } from './audit-events.js';
import { translatePgError } from './pg-errors.js';

export type ProductAssetRow = typeof productAssets.$inferSelect;
export type AssetState = (typeof ASSET_STATES)[number];

export interface NewPendingAssetInput {
  productId: string;
  /** Built by `@veilcommerce/storage` from server-derived ids only. Globally unique. */
  objectKey: string;
  /** From `nextVersion`, allocated in the SAME transaction under the product's row lock. */
  version: number;
  /** The merchant's original filename, kept verbatim for display (the key carries a sanitised one). */
  fileName: string;
  contentType: string;
  /** When the upload intent stops being usable. */
  intentExpiresAt: Date;
}

export interface VerifiedAssetInput {
  /** Lower-case hex SHA-256 the server computed by reading the stored object back. */
  contentHash: string;
  /** Size the server measured, never the client-declared `content-length`. */
  sizeBytes: bigint;
  /** Sniffed/confirmed content type; defaults to the pending row's value when omitted. */
  contentType?: string | undefined;
}

/**
 * At most ten assets per product in a non-`quarantined` state (docs/M2_DESIGN.md section 3.5).
 * Quarantined rows are kept for the audit trail and do not count, so a merchant cannot be locked
 * out of their own product by ten failed uploads.
 */
export const MAX_ASSETS_PER_PRODUCT = 10;

const ASSET_CONFLICTS = {
  product_assets_object_key_unique: 'objectKey',
  product_assets_product_id_version_unique: 'version',
} as const;

const ASSET_CHECKS = {
  product_assets_version_positive_check: 'version',
  product_assets_size_nonnegative_check: 'sizeBytes',
  product_assets_content_hash_sha256_check: 'contentHash',
  product_assets_verified_requires_hash_and_size_check: 'state',
  product_assets_quarantine_reason_check: 'quarantineReason',
} as const;

const WRITE_ERRORS = {
  unique: ASSET_CONFLICTS,
  check: ASSET_CHECKS,
  rlsAsForbidden: true,
} as const;

function tenant(scope: StoreScope) {
  return eq(productAssets.storeId, scope.storeId);
}

function invalidState(from: AssetState, to: string, what: string): never {
  throw new AppError('INVALID_STATE_TRANSITION', what, {
    details: { field: 'state', from, to },
  });
}

/** Every asset of one product, oldest version first. Merchant-facing: includes `object_key`. */
async function listForProduct(scope: StoreScope, productId: string): Promise<ProductAssetRow[]> {
  return scope.tx
    .select()
    .from(productAssets)
    .where(and(tenant(scope), eq(productAssets.productId, productId)))
    .orderBy(asc(productAssets.version));
}

async function getById(scope: StoreScope, assetId: string): Promise<ProductAssetRow | null> {
  const rows = await scope.tx
    .select()
    .from(productAssets)
    .where(and(tenant(scope), eq(productAssets.id, assetId)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Next version number for a product: `max(version) + 1`.
 *
 * MUST run in the same transaction as the `createPending` that consumes it. `SELECT … FOR UPDATE`
 * on the product row serialises concurrent intents; without it two requests both read the same
 * `max(version)` and the second insert dies on `product_assets_product_id_version_unique` (23505),
 * which the browser sees as a failed upload for no reason it could act on.
 *
 * Returns `null` when the product is not visible to the scope, so the caller answers 404.
 */
async function nextVersion(scope: StoreScope, productId: string): Promise<number | null> {
  const locked = await scope.tx.execute<{ id: string }>(
    sql`SELECT ${products.id} FROM ${products}
        WHERE ${products.id} = ${productId}::uuid AND ${products.storeId} = ${scope.storeId}::uuid
        FOR UPDATE`,
  );
  if (locked.length === 0) return null;
  const rows = await scope.tx
    .select({ next: sql<string>`(coalesce(max(${productAssets.version}), 0) + 1)::text` })
    .from(productAssets)
    .where(and(tenant(scope), eq(productAssets.productId, productId)));
  return Number(rows[0]?.next ?? 1);
}

/**
 * Write the `pending` row for an upload intent. The row exists before any byte is PUT, because the
 * object key has to be fixed first - which is also why versions are monotonic but not gapless.
 * Returns `null` when the product is not visible.
 */
async function createPending(
  scope: StoreScope,
  input: NewPendingAssetInput,
  actor: AuditActor = {},
): Promise<ProductAssetRow | null> {
  const live = await scope.tx
    .select({ count: sql<string>`count(*)::text` })
    .from(productAssets)
    .where(
      and(
        tenant(scope),
        eq(productAssets.productId, input.productId),
        ne(productAssets.state, 'quarantined'),
      ),
    );
  if (Number(live[0]?.count ?? 0) >= MAX_ASSETS_PER_PRODUCT) {
    throw new AppError('UNPROCESSABLE', 'this product already has the maximum number of files', {
      details: { field: 'assets', reason: 'asset_limit_reached', limit: MAX_ASSETS_PER_PRODUCT },
    });
  }

  let inserted: { id: string } | undefined;
  try {
    const rows = await scope.tx
      .insert(productAssets)
      .values({
        storeId: scope.storeId,
        productId: input.productId,
        objectKey: input.objectKey,
        version: input.version,
        fileName: input.fileName,
        contentType: input.contentType,
        state: 'pending',
        intentExpiresAt: input.intentExpiresAt,
      })
      .returning({ id: productAssets.id });
    inserted = rows[0];
  } catch (error) {
    // 23503 on the composite FK means the product does not exist in this tenant: 404, not 500.
    translatePgError(error, WRITE_ERRORS);
  }
  if (!inserted) throw new Error('product_assets insert returned no row');
  const created = await getById(scope, inserted.id);
  if (!created) throw new Error('created asset is not visible to its creator');
  await auditEventsRepository.record(scope, {
    action: 'asset.intent',
    resourceId: created.id,
    actorId: actor.userId ?? null,
    ipHash: actor.ipHash ?? null,
    metadata: { productId: input.productId, version: created.version },
  });
  return created;
}

/**
 * Accept an upload: the server read the object back, the size matched the intent ceiling and the
 * file signature matched the declared content type. Only a `pending` row may be verified; any
 * other state is `INVALID_STATE_TRANSITION` (409). Clears `intent_expires_at`.
 */
async function markVerified(
  scope: StoreScope,
  assetId: string,
  input: VerifiedAssetInput,
  actor: AuditActor = {},
): Promise<ProductAssetRow | null> {
  const current = await getById(scope, assetId);
  if (!current) return null;
  if (current.state !== 'pending') {
    invalidState(current.state, 'verified', `a ${current.state} upload cannot be verified`);
  }
  const now = new Date();
  try {
    await scope.tx
      .update(productAssets)
      .set({
        state: 'verified',
        contentHash: input.contentHash,
        sizeBytes: input.sizeBytes,
        ...(input.contentType === undefined ? {} : { contentType: input.contentType }),
        verifiedAt: now,
        intentExpiresAt: null,
        quarantineReason: null,
        updatedAt: now,
      })
      .where(and(tenant(scope), eq(productAssets.id, assetId), eq(productAssets.state, 'pending')));
  } catch (error) {
    translatePgError(error, WRITE_ERRORS);
  }
  const verified = await getById(scope, assetId);
  await auditEventsRepository.record(scope, {
    action: 'asset.verify',
    resourceId: assetId,
    actorId: actor.userId ?? null,
    ipHash: actor.ipHash ?? null,
    // The hash is a fingerprint of merchant content, not a secret, but it is noise in an audit
    // trail; the version and the measured size are what an operator needs.
    metadata: { version: current.version, sizeBytes: input.sizeBytes.toString() },
  });
  return verified;
}

/**
 * Refuse an upload. The caller deletes the object from storage first; the row stays with a
 * machine-readable reason so the failure is auditable and the version number is not reused.
 * Only a `pending` row may be quarantined.
 */
async function markQuarantined(
  scope: StoreScope,
  assetId: string,
  reason: string,
  actor: AuditActor = {},
): Promise<ProductAssetRow | null> {
  const current = await getById(scope, assetId);
  if (!current) return null;
  if (current.state !== 'pending') {
    invalidState(current.state, 'quarantined', `a ${current.state} upload cannot be quarantined`);
  }
  const now = new Date();
  try {
    await scope.tx
      .update(productAssets)
      .set({
        state: 'quarantined',
        quarantineReason: reason,
        intentExpiresAt: null,
        verifiedAt: null,
        updatedAt: now,
      })
      .where(and(tenant(scope), eq(productAssets.id, assetId), eq(productAssets.state, 'pending')));
  } catch (error) {
    translatePgError(error, WRITE_ERRORS);
  }
  const quarantined = await getById(scope, assetId);
  await auditEventsRepository.record(scope, {
    action: 'asset.quarantine',
    resourceId: assetId,
    actorId: actor.userId ?? null,
    ipHash: actor.ipHash ?? null,
    metadata: { version: current.version, reason },
  });
  return quarantined;
}

/**
 * Remove an asset row. Allowed only while `pending` (an abandoned intent) or `quarantined` (a
 * refused upload). A `verified` asset may have been sold - `order_items.asset_version` freezes the
 * version - so it is never deleted; that is `INVALID_STATE_TRANSITION`.
 *
 * Returns `false` when the row is not visible, so the caller answers 404 without an existence leak.
 */
async function deleteById(
  scope: StoreScope,
  assetId: string,
  actor: AuditActor = {},
): Promise<boolean> {
  const current = await getById(scope, assetId);
  if (!current) return false;
  if (current.state === 'verified') {
    invalidState(current.state, 'deleted', 'a verified file cannot be deleted, only superseded');
  }
  const rows = await scope.tx
    .delete(productAssets)
    .where(and(tenant(scope), eq(productAssets.id, assetId)))
    .returning({ id: productAssets.id });
  if (rows.length === 0) return false;
  await auditEventsRepository.record(scope, {
    action: 'asset.delete',
    resourceId: assetId,
    actorId: actor.userId ?? null,
    ipHash: actor.ipHash ?? null,
    metadata: { version: current.version, state: current.state },
  });
  return true;
}

export const productAssetsRepository = {
  listForProduct,
  getById,
  nextVersion,
  createPending,
  markVerified,
  markQuarantined,
  deleteById,
} as const;
