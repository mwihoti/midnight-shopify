/**
 * Store repository (the tenant-aware repository pattern, extended for M1 store management).
 *
 * Three access paths, each bound to the scope helper that matches the RLS policy behind it:
 *   - `StoreScope`  (withStoreScope): the scoped store itself; the only tenant id used is the one in
 *     the scope, which comes from the server-derived request context (verified session ->
 *     membership -> store), never from a client body/query/header.
 *   - `UserScope`   (withUserScope): the verified user's organisations' stores (dashboard, create,
 *     settings). Every query filters by membership / owner_id explicitly AND the drizzle/0003
 *     policies back it: any member reads (`stores_org_member_read`); only managers - membership role
 *     `owner` | `admin`, or `organizations.owner_id` - insert / update / delete
 *     (`stores_org_manager_insert/update/delete`). A plain `member` is refused here (FORBIDDEN) and,
 *     should this code be wrong, by RLS (42501 on INSERT, zero rows on UPDATE).
 *   - `PublicScope` (withPublicScope): a published store by slug (storefront resolution); backed by
 *     `stores_published_public_read`. Draft/archived stores are invisible on this path and the
 *     projection never includes `org_id`.
 *
 * State rules enforced by `update` (the API validates field shapes, this file validates state):
 *   - slug: editable until the store is FIRST published (`published_at IS NULL`); after that it is
 *     fixed for good, even while unpublished or archived, so a slug that has been public can never
 *     be freed for another tenant (`canChangeSlug`).
 *   - status: `ALLOWED_STORE_TRANSITIONS` - draft -> published | archived; published -> draft |
 *     archived; archived -> draft only (an archived store is restored to draft, never republished
 *     directly). Same status again is a no-op.
 *
 * Client-facing outcomes are `AppError`s (`CONFLICT` with `details.field = 'slug'`, `FORBIDDEN`,
 * `INVALID_STATE_TRANSITION` with `details.field = 'slug' | 'status'`); a hidden or missing store is
 * simply `null` so the API can answer 404 without an existence leak.
 *
 * Lifecycle audit (M2, closing M1 open item 5): `create` and `update` append an `audit_events` row
 * through `auditEventsRepository.recordForUser`. These run under a user scope, where
 * `veilcommerce_current_store_id()` is NULL, so the tenant policy would refuse the INSERT; the
 * `audit_events_org_member_insert` policy from drizzle/0006 permits exactly this row (actor_id must
 * be the acting user, the store must be in one of their organisations). The insert is inside the
 * same transaction as the write it describes, so a rolled-back update leaves no audit row.
 *
 * Open item (M4 deletion flow): stores survive the soft-deletion of their owner (`users.deleted_at`);
 * a published store stays publicly resolvable until that flow decides otherwise.
 */
import { AppError } from '@veilcommerce/shared';
import { and, asc, eq, sql } from 'drizzle-orm';

import type { PublicScope, StoreScope, UserScope } from '../client.js';
import { type STORE_STATUSES, memberships, organizations, stores } from '../schema/index.js';
import { auditEventsRepository, statusTransitionVerb } from './audit-events.js';
import { type MembershipRole, isManagerRole, roleExpression } from './organizations.js';
import { translatePgError } from './pg-errors.js';

export type StoreRow = typeof stores.$inferSelect;
export type StoreStatus = (typeof STORE_STATUSES)[number];

/** A store as seen from a user scope: the row plus the caller's role in the owning organisation. */
export interface StoreWithRole extends StoreRow {
  role: MembershipRole;
}

/** Public storefront projection. Deliberately no `org_id`; `id` is needed to open a store scope. */
export interface PublicStoreRow {
  id: string;
  slug: string;
  name: string;
  status: StoreStatus;
  currency: string;
  description: string | null;
  supportEmail: string | null;
  themeJson: Record<string, unknown>;
  publishedAt: Date | null;
}

export interface NewStoreInput {
  /** Organisation the caller manages (verified by the caller via `organizationsRepository.managerRole`). */
  orgId: string;
  /** Validated against `storeSlugSchema` by the API (reserved words refused). */
  slug: string;
  name: string;
  /** ISO-4217 upper-case; defaults to USD. */
  currency?: string | undefined;
}

export interface StorePatch {
  name?: string | undefined;
  /** `null` clears. */
  description?: string | null | undefined;
  /** `null` clears. */
  supportEmail?: string | null | undefined;
  /** Sanitised tokens only (`storeThemeSchema`); never arbitrary JavaScript. */
  themeJson?: Record<string, unknown> | undefined;
  /** Allowed only while the store has never been published (`canChangeSlug`). */
  slug?: string | undefined;
  /** Must be reachable from the current status (`ALLOWED_STORE_TRANSITIONS`); same status is a no-op. */
  status?: StoreStatus | undefined;
}

/**
 * Status transitions a manager may request. Repeating the current status is always accepted as a
 * no-op; anything not listed is `INVALID_STATE_TRANSITION` (`details: { field: 'status', from, to }`).
 * `archived` deliberately has no direct way back to `published`: restore to `draft`, review, publish.
 */
export const ALLOWED_STORE_TRANSITIONS: Readonly<Record<StoreStatus, readonly StoreStatus[]>> = {
  draft: ['published', 'archived'],
  published: ['draft', 'archived'],
  archived: ['draft'],
};

/** Whether `from -> to` is allowed by `ALLOWED_STORE_TRANSITIONS` (same status counts as allowed). */
export function canTransitionStore(from: StoreStatus, to: StoreStatus): boolean {
  return from === to || ALLOWED_STORE_TRANSITIONS[from].includes(to);
}

/**
 * The slug is editable only while the store has never been published. `publishedAt` is the row's
 * `published_at` (a `Date`) or its ISO string in a DTO; once set it is never cleared, so this is the
 * one rule both the API and the web form apply.
 */
export function canChangeSlug(publishedAt: Date | string | null | undefined): boolean {
  return publishedAt === null || publishedAt === undefined;
}

const SLUG_CONFLICT = { stores_slug_unique: 'slug' } as const;

const publicProjection = {
  id: stores.id,
  slug: stores.slug,
  name: stores.name,
  status: stores.status,
  currency: stores.currency,
  description: stores.description,
  supportEmail: stores.supportEmail,
  themeJson: sql<Record<string, unknown>>`${stores.themeJson}`,
  publishedAt: stores.publishedAt,
};

/**
 * Stores visible to the user with their role, filtered explicitly: a membership row in the owning
 * organisation OR `organizations.owner_id` (mirrors drizzle/0003's manager function). RLS is the
 * backstop, not the filter - the permissive published-read policy would otherwise also surface
 * other merchants' public stores.
 */
function selectForUser(scope: UserScope, storeId?: string) {
  const visible = sql`(${memberships.id} IS NOT NULL OR ${organizations.ownerId} = ${scope.userId})`;
  return scope.tx
    .select({ store: stores, role: roleExpression(scope.userId) })
    .from(stores)
    .innerJoin(organizations, eq(organizations.id, stores.orgId))
    .leftJoin(
      memberships,
      sql`${memberships.orgId} = ${stores.orgId} AND ${memberships.userId} = ${scope.userId}`,
    )
    .where(storeId === undefined ? visible : and(visible, eq(stores.id, storeId)))
    .orderBy(asc(stores.createdAt));
}

function withRole(row: { store: StoreRow; role: MembershipRole }): StoreWithRole {
  return { ...row.store, role: row.role };
}

/** The scoped store itself, or null if the tenant id does not exist (or RLS hides it). */
async function get(scope: StoreScope): Promise<StoreRow | null> {
  const rows = await scope.tx.select().from(stores).where(eq(stores.id, scope.storeId)).limit(1);
  return rows[0] ?? null;
}

/** Update sanitised theme tokens. Only the scoped store can be touched. */
async function updateTheme(
  scope: StoreScope,
  themeJson: Record<string, unknown>,
): Promise<StoreRow | null> {
  const rows = await scope.tx
    .update(stores)
    .set({ themeJson, updatedAt: new Date() })
    .where(and(eq(stores.id, scope.storeId)))
    .returning();
  return rows[0] ?? null;
}

/**
 * Public storefront resolution: a PUBLISHED store by slug, or null. Works without any tenant or
 * user scope (the app role's `stores_published_public_read` policy), so the API can turn a URL slug
 * into a `storeId` and then open `withStoreScope` for the catalogue. The projection carries the
 * public copy (name, description, support e-mail, theme) and never `org_id`.
 */
async function findPublishedBySlug(
  scope: PublicScope | UserScope | StoreScope,
  slug: string,
): Promise<PublicStoreRow | null> {
  const rows = await scope.tx
    .select(publicProjection)
    .from(stores)
    .where(and(eq(stores.slug, slug), eq(stores.status, 'published')))
    .limit(1);
  return rows[0] ?? null;
}

/** Dashboard list: every store of every organisation the verified user belongs to, with their role. */
async function listForUser(scope: UserScope): Promise<StoreWithRole[]> {
  const rows = await selectForUser(scope);
  return rows.map(withRole);
}

/** One store with the caller's role, or null when it does not exist or is not theirs (no leak). */
async function getForUser(scope: UserScope, storeId: string): Promise<StoreWithRole | null> {
  const rows = await selectForUser(scope, storeId);
  const row = rows[0];
  return row ? withRole(row) : null;
}

/**
 * Create a draft store in an organisation the caller manages. The API checks the manager role first
 * (`organizationsRepository.managerRole`); RLS `stores_org_manager_insert` is the backstop and
 * surfaces as `FORBIDDEN`. A taken slug surfaces as `CONFLICT` with `details.field = 'slug'`.
 */
async function create(scope: UserScope, input: NewStoreInput): Promise<StoreWithRole> {
  let inserted: { id: string } | undefined;
  try {
    const rows = await scope.tx
      .insert(stores)
      .values({
        orgId: input.orgId,
        slug: input.slug,
        name: input.name,
        currency: input.currency ?? 'USD',
      })
      .returning({ id: stores.id });
    inserted = rows[0];
  } catch (error) {
    translatePgError(error, {
      unique: SLUG_CONFLICT,
      rlsAsForbidden: true,
      forbiddenMessage: 'only an organisation owner or admin can create a store',
    });
  }
  if (!inserted) throw new Error('stores insert returned no row');
  const created = await getForUser(scope, inserted.id);
  if (!created) throw new Error('created store is not visible to its creator');
  await auditEventsRepository.recordForUser(scope, {
    action: 'store.create',
    storeId: created.id,
    orgId: created.orgId,
    resourceId: created.id,
    metadata: { slug: created.slug, currency: created.currency },
  });
  return created;
}

/**
 * Settings update by a manager. Rules (design section 3.4, tightened after review):
 *   - `slug` may change only while the store has never been published (`published_at IS NULL`;
 *     `INVALID_STATE_TRANSITION` `{ field: 'slug', reason: 'published_before', status }` otherwise)
 *     and a taken slug is `CONFLICT` (`details.field = 'slug'`);
 *   - `status` must follow `ALLOWED_STORE_TRANSITIONS` (`INVALID_STATE_TRANSITION`
 *     `{ field: 'status', from, to }` otherwise); the same status again is a no-op;
 *   - `published_at` is set on the FIRST transition to `published` and never rewritten;
 *   - a plain `member` gets `FORBIDDEN`; a store the caller cannot see is `null` (404 upstream).
 * Field validation (lengths, e-mail shape, theme tokens, status vocabulary) is the API's job.
 */
async function update(
  scope: UserScope,
  storeId: string,
  patch: StorePatch,
): Promise<StoreWithRole | null> {
  const current = await getForUser(scope, storeId);
  if (!current) return null;
  if (!isManagerRole(current.role)) {
    throw new AppError('FORBIDDEN', 'only an organisation owner or admin can edit a store', {
      details: { reason: 'manager_role_required', role: current.role },
    });
  }

  const set: Partial<typeof stores.$inferInsert> = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.supportEmail !== undefined) set.supportEmail = patch.supportEmail;
  if (patch.themeJson !== undefined) set.themeJson = patch.themeJson;
  if (patch.slug !== undefined && patch.slug !== current.slug) {
    if (!canChangeSlug(current.publishedAt)) {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        'the slug is fixed once the store has been published',
        { details: { field: 'slug', reason: 'published_before', status: current.status } },
      );
    }
    set.slug = patch.slug;
  }
  if (patch.status !== undefined && patch.status !== current.status) {
    if (!canTransitionStore(current.status, patch.status)) {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        `a store cannot go from ${current.status} to ${patch.status}`,
        { details: { field: 'status', from: current.status, to: patch.status } },
      );
    }
    set.status = patch.status;
    if (patch.status === 'published' && current.publishedAt === null) {
      set.publishedAt = new Date();
    }
  }
  if (Object.keys(set).length === 0) return current;
  const changedFields = Object.keys(set);
  set.updatedAt = new Date();

  let updated: { id: string } | undefined;
  try {
    const rows = await scope.tx
      .update(stores)
      .set(set)
      .where(eq(stores.id, storeId))
      .returning({ id: stores.id });
    updated = rows[0];
  } catch (error) {
    translatePgError(error, { unique: SLUG_CONFLICT, rlsAsForbidden: true });
  }
  if (!updated) {
    // The role check above passed but RLS filtered the UPDATE to zero rows: the membership changed
    // underneath us. Same answer as the explicit check, so the client sees one behaviour.
    throw new AppError('FORBIDDEN', 'only an organisation owner or admin can edit a store', {
      details: { reason: 'rls' },
    });
  }
  // M1 open item 5, closed in M2: store lifecycle changes are audit rows, not just a pino line.
  // The status move gets the same verb vocabulary as a product's (publish / unpublish / archive /
  // restore) so an operator reading the trail does not have to diff `from` and `to` by eye.
  await auditEventsRepository.recordForUser(scope, {
    action:
      set.status === undefined
        ? 'store.update'
        : `store.${statusTransitionVerb(current.status, set.status)}`,
    storeId,
    orgId: current.orgId,
    resourceId: storeId,
    metadata: {
      fields: changedFields,
      ...(set.status === undefined ? {} : { from: current.status, to: set.status }),
    },
  });
  return getForUser(scope, storeId);
}

export const storesRepository = {
  get,
  updateTheme,
  findPublishedBySlug,
  listForUser,
  getForUser,
  create,
  update,
} as const;
