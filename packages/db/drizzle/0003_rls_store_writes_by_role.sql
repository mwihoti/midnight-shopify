-- Custom (hand-written) migration: store writes under a user scope follow membership_role.
-- Generated as an empty file by `drizzle-kit generate --custom --name rls_store_writes_by_role`;
-- drizzle-kit only journals it.
--
-- Why (M0 verification, round 2): 0002's `stores_org_member_access` was FOR ALL for every row in
-- memberships, so at the RLS layer a plain `member` could UPDATE or DELETE their organisation's
-- stores although the schema distinguishes owner | admin | member (membership_role) and the
-- organizations / memberships policies already reserve writes for the owner. Same tenant, so not a
-- cross-tenant leak, but the backstop was weaker than the data model promises.
--
-- Model after this migration (veilcommerce_app only; the service role still bypasses RLS):
--   * stores_org_member_read     any member of the owning organisation may SELECT its stores
--                                (dashboard selector), published or not.
--   * stores_org_manager_insert  } INSERT / UPDATE / DELETE are reserved for "managers":
--   * stores_org_manager_update  } membership role owner or admin, or the organisation's owner_id
--   * stores_org_manager_delete  } (so an organisation creator is never locked out of its stores
--                                  even before their owner membership row exists).
--   stores_tenant_isolation (0001) and stores_published_public_read (0002) are unchanged.
--   Policies stay permissive (OR-combined); repositories MUST keep filtering explicitly and the
--   API derives roles from memberships itself. RLS is the backstop, not the authorisation check.

CREATE OR REPLACE FUNCTION veilcommerce_current_user_managed_org_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT m.org_id FROM memberships m
   WHERE m.user_id = veilcommerce_current_user_id()
     AND m.role IN ('owner', 'admin')
  UNION
  SELECT o.id FROM organizations o
   WHERE o.owner_id = veilcommerce_current_user_id()
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION veilcommerce_current_user_managed_org_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION veilcommerce_current_user_managed_org_ids() TO veilcommerce_app, veilcommerce_service;
--> statement-breakpoint
COMMENT ON FUNCTION veilcommerce_current_user_managed_org_ids() IS
  'Organisations the current app.current_user_id may manage: membership role owner/admin, or organizations.owner_id. SECURITY DEFINER so store policies can consult memberships/organizations without recursing into their policies.';
--> statement-breakpoint
DROP POLICY "stores_org_member_access" ON "stores";
--> statement-breakpoint
CREATE POLICY "stores_org_member_read" ON "stores"
  FOR SELECT TO veilcommerce_app
  USING ("org_id" IN (SELECT veilcommerce_current_user_org_ids()));
--> statement-breakpoint
CREATE POLICY "stores_org_manager_insert" ON "stores"
  FOR INSERT TO veilcommerce_app
  WITH CHECK ("org_id" IN (SELECT veilcommerce_current_user_managed_org_ids()));
--> statement-breakpoint
CREATE POLICY "stores_org_manager_update" ON "stores"
  FOR UPDATE TO veilcommerce_app
  USING ("org_id" IN (SELECT veilcommerce_current_user_managed_org_ids()))
  WITH CHECK ("org_id" IN (SELECT veilcommerce_current_user_managed_org_ids()));
--> statement-breakpoint
CREATE POLICY "stores_org_manager_delete" ON "stores"
  FOR DELETE TO veilcommerce_app
  USING ("org_id" IN (SELECT veilcommerce_current_user_managed_org_ids()));
--> statement-breakpoint
COMMENT ON TABLE "stores" IS
  'TENANT ROOT. Tenancy rule (plan s4): store_id on every child table is denormalised and pinned by composite FKs; permissions derive from verified server identity, never from client-supplied store_id. RLS for veilcommerce_app: stores_tenant_isolation (app.current_store_id), stores_published_public_read (SELECT of published stores, e.g. storefront slug lookup), stores_org_member_read (any member of the owning organisation, via app.current_user_id), stores_org_manager_insert/update/delete (membership role owner or admin, or organizations.owner_id). Only veilcommerce_service bypasses RLS.';
