/**
 * Product repository (example of the tenant-aware repository pattern).
 *
 * All reads and writes are filtered by `scope.storeId` explicitly AND protected by RLS. The
 * `storeId` is never accepted as a separate parameter so callers cannot pass a client-supplied
 * value by accident - they must go through `withStoreScope()` with a server-derived tenant id.
 *
 * Product CRUD flows (validation, publishing rules, asset upload) are M1; this file only shows
 * the scoping contract.
 */
import { and, asc, eq } from 'drizzle-orm';

import type { StoreScope } from '../client.js';
import { type PRODUCT_STATUSES, products } from '../schema/index.js';

export type ProductRow = typeof products.$inferSelect;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export interface NewProductInput {
  slug: string;
  title: string;
  description?: string;
  priceMinor: bigint;
  currency: string;
  status?: ProductStatus;
}

export const productsRepository = {
  async list(scope: StoreScope, filter: { status?: ProductStatus } = {}): Promise<ProductRow[]> {
    const where = filter.status
      ? and(eq(products.storeId, scope.storeId), eq(products.status, filter.status))
      : eq(products.storeId, scope.storeId);
    return scope.tx.select().from(products).where(where).orderBy(asc(products.createdAt));
  },

  async getBySlug(scope: StoreScope, slug: string): Promise<ProductRow | null> {
    const rows = await scope.tx
      .select()
      .from(products)
      .where(and(eq(products.storeId, scope.storeId), eq(products.slug, slug)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** Inserts into the scoped store only; `storeId` is taken from the scope, never from `input`. */
  async create(scope: StoreScope, input: NewProductInput): Promise<ProductRow> {
    const rows = await scope.tx
      .insert(products)
      .values({
        storeId: scope.storeId,
        slug: input.slug,
        title: input.title,
        description: input.description ?? '',
        priceMinor: input.priceMinor,
        currency: input.currency,
        status: input.status ?? 'draft',
      })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('insert returned no row');
    return row;
  },
} as const;
