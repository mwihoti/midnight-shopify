-- Custom (hand-written) migration: RLS for the identity tables and the two app-role paths that
-- exist before a store scope does. Generated as an empty file by
-- `drizzle-kit generate --custom --name rls_identity_public_read`; drizzle-kit only journals it.
--
-- Why (M0 verification, round 1): migration 0001 left `users` (email PII, auth_user_id),
-- `organizations` and `memberships` without RLS while granting the app role SELECT/INSERT/UPDATE/
-- DELETE on them, so a request scoped to one store could read every merchant's email. It also
-- gave `stores` a single "id = current store" policy, which meant resolving a public storefront by
-- slug, listing an organisation's stores and creating a store could only run under the
-- BYPASSRLS service role - exactly the paths plan section 4 wants covered by defence in depth.
--
-- Model added here (all policies are for veilcommerce_app; the service role still bypasses RLS):
--   * app.current_user_id  - second transaction-local setting, set by withUserScope() from the
--                            VERIFIED identity (Supabase JWT -> users.id). NULL when unset.
--   * users                - a user sees/edits only their own row; members of the same organisation
--                            are readable (dashboard member list), nobody else.
--   * organizations        - members read; the owner writes (create/update/delete).
--   * memberships          - members read their org's roster; the org owner writes.
--   * stores               - (a) ANY app-role transaction may read PUBLISHED stores (public
--                            storefront resolution by slug; no scope needed);
--                            (b) org members read/create/update their organisation's stores
--                            (dashboard selector, onboarding) under a user scope.
--   The 0001 store-scoped policies are unchanged: a store scope still sees exactly one tenant's
--   child rows. Policies are permissive (OR-combined), so repositories MUST keep filtering
--   explicitly (RLS is the backstop, not the query).
--
-- Recursion note: policies on memberships/organizations need "which orgs is the current user in".
-- veilcommerce_current_user_org_ids() is SECURITY DEFINER (runs as the table owner, which bypasses
-- RLS) so that lookup does not re-enter the memberships policy and loop.

CREATE OR REPLACE FUNCTION veilcommerce_current_user_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $fn$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid
$fn$;
--> statement-breakpoint
COMMENT ON FUNCTION veilcommerce_current_user_id() IS
  'Verified user id for RLS. Set per transaction by withUserScope() via set_config(''app.current_user_id'', <uuid>, true). Never derived from client input.';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION veilcommerce_current_user_org_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT m.org_id FROM memberships m WHERE m.user_id = veilcommerce_current_user_id()
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION veilcommerce_current_user_org_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION veilcommerce_current_user_org_ids() TO veilcommerce_app, veilcommerce_service;
--> statement-breakpoint
COMMENT ON FUNCTION veilcommerce_current_user_org_ids() IS
  'Organisations the current app.current_user_id belongs to. SECURITY DEFINER so RLS policies can consult memberships without recursing into the memberships policy.';
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- users: PII. Self row for everything; same-organisation members readable.
-- ---------------------------------------------------------------------------
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "users_self" ON "users"
  FOR ALL TO veilcommerce_app
  USING ("id" = veilcommerce_current_user_id())
  WITH CHECK ("id" = veilcommerce_current_user_id());
--> statement-breakpoint
CREATE POLICY "users_org_members_read" ON "users"
  FOR SELECT TO veilcommerce_app
  USING (EXISTS (
    SELECT 1 FROM "memberships" m
    WHERE m."user_id" = "users"."id"
      AND m."org_id" IN (SELECT veilcommerce_current_user_org_ids())
  ));
--> statement-breakpoint
COMMENT ON TABLE "users" IS
  'Identity (PII: email). RLS: users_self (own row, all commands) + users_org_members_read (teammates, read-only), keyed on app.current_user_id set by withUserScope(). Platform paths use the service role.';
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- organizations: members read, owner writes.
-- ---------------------------------------------------------------------------
ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "organizations_member_read" ON "organizations"
  FOR SELECT TO veilcommerce_app
  USING ("id" IN (SELECT veilcommerce_current_user_org_ids()));
--> statement-breakpoint
CREATE POLICY "organizations_owner_write" ON "organizations"
  FOR ALL TO veilcommerce_app
  USING ("owner_id" = veilcommerce_current_user_id())
  WITH CHECK ("owner_id" = veilcommerce_current_user_id());
--> statement-breakpoint
COMMENT ON TABLE "organizations" IS
  'Merchant organisation. RLS: members read (organizations_member_read), owner writes (organizations_owner_write), keyed on app.current_user_id.';
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- memberships: members read the roster, the organisation owner writes it.
-- ---------------------------------------------------------------------------
ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "memberships_member_read" ON "memberships"
  FOR SELECT TO veilcommerce_app
  USING (
    "user_id" = veilcommerce_current_user_id()
    OR "org_id" IN (SELECT veilcommerce_current_user_org_ids())
  );
--> statement-breakpoint
CREATE POLICY "memberships_owner_write" ON "memberships"
  FOR ALL TO veilcommerce_app
  USING ("org_id" IN (SELECT o."id" FROM "organizations" o WHERE o."owner_id" = veilcommerce_current_user_id()))
  WITH CHECK ("org_id" IN (SELECT o."id" FROM "organizations" o WHERE o."owner_id" = veilcommerce_current_user_id()));
--> statement-breakpoint
COMMENT ON TABLE "memberships" IS
  'User <-> organisation roles. RLS: members read their orgs'' rosters (memberships_member_read); the org owner writes (memberships_owner_write). Keyed on app.current_user_id.';
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- stores: public published read + organisation-member access, on top of 0001's
-- stores_tenant_isolation (id = app.current_store_id).
-- ---------------------------------------------------------------------------
CREATE POLICY "stores_published_public_read" ON "stores"
  FOR SELECT TO veilcommerce_app
  USING ("status" = 'published');
--> statement-breakpoint
CREATE POLICY "stores_org_member_access" ON "stores"
  FOR ALL TO veilcommerce_app
  USING ("org_id" IN (SELECT veilcommerce_current_user_org_ids()))
  WITH CHECK ("org_id" IN (SELECT veilcommerce_current_user_org_ids()));
--> statement-breakpoint
COMMENT ON TABLE "stores" IS
  'TENANT ROOT. Tenancy rule (plan s4): store_id on every child table is denormalised and pinned by composite FKs; permissions derive from verified server identity, never from client-supplied store_id. RLS for veilcommerce_app: stores_tenant_isolation (app.current_store_id), stores_published_public_read (SELECT of published stores, e.g. storefront slug lookup), stores_org_member_access (members of the owning organisation via app.current_user_id). Only veilcommerce_service bypasses RLS.';
