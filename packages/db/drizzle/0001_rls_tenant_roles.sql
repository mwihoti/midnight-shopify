-- Custom (hand-written) migration: tenant row-level security and database roles.
-- Generated as an empty file by `drizzle-kit generate --custom --name rls_tenant_roles`;
-- drizzle-kit does not manage anything in here, it only records it in the journal.
--
-- Model (plan section 4, "enforce database RLS as defense in depth"):
--   * veilcommerce_app     - NOLOGIN role subject to RLS. withStoreScope() does
--                            `SET LOCAL ROLE veilcommerce_app` and sets `app.current_store_id`
--                            for the transaction; every policy compares store_id to that setting.
--   * veilcommerce_service - NOLOGIN role with BYPASSRLS. Cross-tenant by design; only the
--                            documented platform paths (webhook ingress, outbox worker,
--                            reconciliation, seed) may use it. Audit every call site.
--   Both roles are granted to the role running this migration so local dev / CI can SET ROLE.
--   Deployments create real LOGIN users and `GRANT veilcommerce_app TO <api_user>` /
--   `GRANT veilcommerce_service TO <worker_user>` themselves - no passwords live here.
--   Table owners / superusers bypass RLS regardless (FORCE is intentionally not used so that
--   migrations and operator psql sessions keep working); application code must therefore ALWAYS
--   go through withStoreScope()/withServiceScope() rather than the owner connection.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'veilcommerce_app') THEN
    CREATE ROLE veilcommerce_app NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'veilcommerce_service') THEN
    CREATE ROLE veilcommerce_service NOLOGIN NOINHERIT BYPASSRLS;
  END IF;
  -- Make sure the service role keeps BYPASSRLS even if it pre-existed from an older cluster.
  ALTER ROLE veilcommerce_service BYPASSRLS;
  -- Let the migrating user (dev superuser / CI user) assume both roles.
  EXECUTE format('GRANT veilcommerce_app, veilcommerce_service TO %I', current_user);
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO veilcommerce_app, veilcommerce_service;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO veilcommerce_app, veilcommerce_service;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO veilcommerce_app, veilcommerce_service;
--> statement-breakpoint
-- Tenant id for the current transaction. NULL when unscoped, so every policy evaluates to NULL
-- (= no rows) instead of erroring on ''::uuid.
CREATE OR REPLACE FUNCTION veilcommerce_current_store_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $fn$
  SELECT NULLIF(current_setting('app.current_store_id', true), '')::uuid
$fn$;
--> statement-breakpoint
COMMENT ON FUNCTION veilcommerce_current_store_id() IS
  'Tenant scope for RLS. Set per transaction by withStoreScope() via set_config(''app.current_store_id'', <uuid>, true). Never derived from client input.';
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- stores: the tenant root. Policy keys on id rather than store_id.
-- ---------------------------------------------------------------------------
ALTER TABLE "stores" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "stores_tenant_isolation" ON "stores"
  FOR ALL TO veilcommerce_app
  USING ("id" = veilcommerce_current_store_id())
  WITH CHECK ("id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "stores" IS
  'TENANT ROOT. Tenancy rule (plan s4): store_id on every child table is denormalised and pinned by composite FKs; permissions derive from verified server identity, never from client-supplied store_id. RLS keyed on app.current_store_id is defence in depth; only veilcommerce_service bypasses it.';
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Store-scoped tables: products, product_assets, payment_accounts, orders, order_items,
-- payment_attempts, webhook_events, entitlements, download_tokens, privacy_credentials,
-- outbox_jobs, audit_events. Rows with store_id IS NULL (platform-level webhook/outbox/audit
-- rows) are invisible to the app role and only reachable through the service role.
-- ---------------------------------------------------------------------------
ALTER TABLE "products" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "products_tenant_isolation" ON "products" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "products" IS 'Tenant-scoped (store_id). See COMMENT ON TABLE stores for the tenancy rule.';
--> statement-breakpoint
ALTER TABLE "product_assets" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "product_assets_tenant_isolation" ON "product_assets" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "product_assets" IS 'Tenant-scoped (store_id). object_key is a PRIVATE bucket key; never expose it. See COMMENT ON TABLE stores.';
--> statement-breakpoint
ALTER TABLE "payment_accounts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "payment_accounts_tenant_isolation" ON "payment_accounts" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "payment_accounts" IS 'Tenant-scoped (store_id). secret_ref is an opaque pointer into encrypted secret storage, never the secret. See COMMENT ON TABLE stores.';
--> statement-breakpoint
ALTER TABLE "orders" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "orders_tenant_isolation" ON "orders" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "orders" IS 'Tenant-scoped (store_id). customer_email_encrypted is PII ciphertext. See COMMENT ON TABLE stores.';
--> statement-breakpoint
ALTER TABLE "order_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "order_items_tenant_isolation" ON "order_items" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "order_items" IS 'Tenant-scoped (store_id, denormalised from orders and pinned by composite FKs). See COMMENT ON TABLE stores.';
--> statement-breakpoint
ALTER TABLE "payment_attempts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "payment_attempts_tenant_isolation" ON "payment_attempts" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "payment_attempts" IS 'Tenant-scoped (store_id). Amounts are exact numeric, never float. See COMMENT ON TABLE stores.';
--> statement-breakpoint
ALTER TABLE "webhook_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "webhook_events_tenant_isolation" ON "webhook_events" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "webhook_events" IS 'Written by webhook ingress under the service role (tenant unknown until verified). store_id NULL rows are service-only. See COMMENT ON TABLE stores.';
--> statement-breakpoint
ALTER TABLE "entitlements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "entitlements_tenant_isolation" ON "entitlements" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "entitlements" IS 'Tenant-scoped (store_id). unique(order_item_id, sequence_no) makes duplicate settlement idempotent. See COMMENT ON TABLE stores.';
--> statement-breakpoint
ALTER TABLE "download_tokens" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "download_tokens_tenant_isolation" ON "download_tokens" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "download_tokens" IS 'Tenant-scoped (store_id). Stores only token_hash, never the bearer token. See COMMENT ON TABLE stores.';
--> statement-breakpoint
ALTER TABLE "privacy_credentials" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "privacy_credentials_tenant_isolation" ON "privacy_credentials" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "privacy_credentials" IS 'Tenant-scoped (store_id). Opaque commitment + chain refs only; the holder secret is never stored. network_id may never contain mainnet. See COMMENT ON TABLE stores.';
--> statement-breakpoint
ALTER TABLE "outbox_jobs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "outbox_jobs_tenant_isolation" ON "outbox_jobs" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "outbox_jobs" IS 'Transactional outbox. Consumed by the worker under the service role; store_id NULL rows are platform jobs. See COMMENT ON TABLE stores.';
--> statement-breakpoint
ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "audit_events_tenant_isolation" ON "audit_events" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
COMMENT ON TABLE "audit_events" IS 'Operator audit trail with REDACTED metadata. store_id NULL rows are platform-level and service-only. See COMMENT ON TABLE stores.';
