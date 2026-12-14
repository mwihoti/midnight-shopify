/**
 * VeilCommerce Drizzle schema (plan section 4). `drizzle.config.ts` points here.
 *
 * TENANCY RULE (plan section 4, repeated as COMMENT ON TABLE in the RLS migration):
 *
 *   A store is the tenant. Every store-scoped table carries a `store_id` column, denormalised
 *   onto child tables (order_items, product_assets, payment_attempts, entitlements, ...) and
 *   pinned by composite foreign keys `(child_ref, store_id) -> parent(id, store_id)` so a child
 *   can never reference a parent in another store. Org/store permissions are derived from the
 *   verified server-side identity (Supabase JWT -> users -> memberships). `store_id` is NEVER
 *   read from a client request body or query string. Row-level security on these tables
 *   (drizzle/0001_rls_tenant_roles.sql) is defence in depth keyed on the session setting
 *   `app.current_store_id`, which `withStoreScope()` sets inside a transaction. Only the
 *   documented service role may bypass RLS, and only for cross-tenant platform work (webhook
 *   ingress, outbox worker, reconciliation, seeding) - see packages/db/README.md.
 *
 * Non-tenant tables: users, organizations, memberships, user_credentials, sessions (identity /
 * account level; keyed on app.current_user_id, drizzle/0002 + 0005; roles enforced by the API).
 */
export * from './enums.js';
export * from './identity.js';
export * from './stores.js';
export * from './catalog.js';
export * from './commerce.js';
export * from './fulfillment.js';
export * from './ops.js';
