/**
 * Store repository (example of the tenant-aware repository pattern).
 *
 * Three access paths, each bound to the scope helper that matches the RLS policy behind it:
 *   - `StoreScope`  (withStoreScope): the scoped store itself; the only tenant id used is the one in
 *     the scope, which comes from the server-derived request context (verified identity ->
 *     membership -> store), never from a client body/query/header.
 *   - `UserScope`   (withUserScope): the verified user's organisations' stores (dashboard selector).
 *     The query filters by membership explicitly AND the `stores_org_member_read` policy backs it.
 *   - `PublicScope` (withPublicScope): a published store by slug (storefront resolution); backed by
 *     `stores_published_public_read`. Draft/archived stores are invisible on this path.
 *
 * Store creation/publishing flows (validation, slug reservation, onboarding) are M1; the policies
 * already allow an organisation member to INSERT a store under a user scope (tested), so M1 does not
 * need the service role for onboarding.
 */
import { and, asc, eq } from 'drizzle-orm';

import type { PublicScope, StoreScope, UserScope } from '../client.js';
import { memberships, stores } from '../schema/index.js';

export type StoreRow = typeof stores.$inferSelect;

export const storesRepository = {
  /** The scoped store itself, or null if the tenant id does not exist (or RLS hides it). */
  async get(scope: StoreScope): Promise<StoreRow | null> {
    const rows = await scope.tx.select().from(stores).where(eq(stores.id, scope.storeId)).limit(1);
    return rows[0] ?? null;
  },

  /** Update sanitised theme tokens. Only the scoped store can be touched. */
  async updateTheme(
    scope: StoreScope,
    themeJson: Record<string, unknown>,
  ): Promise<StoreRow | null> {
    const rows = await scope.tx
      .update(stores)
      .set({ themeJson, updatedAt: new Date() })
      .where(and(eq(stores.id, scope.storeId)))
      .returning();
    return rows[0] ?? null;
  },

  /**
   * Public storefront resolution: a PUBLISHED store by slug, or null. Works without any tenant or
   * user scope (the app role's `stores_published_public_read` policy), so the API can turn a URL
   * slug into a `storeId` and then open `withStoreScope` for the catalogue.
   */
  async findPublishedBySlug(
    scope: PublicScope | UserScope | StoreScope,
    slug: string,
  ): Promise<StoreRow | null> {
    const rows = await scope.tx
      .select()
      .from(stores)
      .where(and(eq(stores.slug, slug), eq(stores.status, 'published')))
      .limit(1);
    return rows[0] ?? null;
  },

  /**
   * Dashboard selector: every store of every organisation the verified user belongs to. Filters by
   * membership explicitly; RLS (`stores_org_member_read`) is the backstop, not the filter, because
   * the permissive published-read policy would otherwise also surface other merchants' public stores.
   */
  async listForUser(scope: UserScope): Promise<StoreRow[]> {
    const rows = await scope.tx
      .select({ store: stores })
      .from(stores)
      .innerJoin(
        memberships,
        and(eq(memberships.orgId, stores.orgId), eq(memberships.userId, scope.userId)),
      )
      .orderBy(asc(stores.createdAt));
    return rows.map((row) => row.store);
  },
} as const;
