-- Row-level security for credential_challenges (M5), modelled on privacy_credentials in
-- 0001 (tenant isolation) and 0006 (restrictive public-catalogue policy). Tenant-scoped by store_id;
-- the storefront public_catalog scope must never see a verifier challenge.

ALTER TABLE "credential_challenges" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "credential_challenges_tenant_isolation" ON "credential_challenges" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
CREATE POLICY "credential_challenges_not_public_catalog" ON "credential_challenges"
  AS RESTRICTIVE FOR ALL TO veilcommerce_app
  USING (veilcommerce_scope_kind() <> 'public_catalog')
  WITH CHECK (veilcommerce_scope_kind() <> 'public_catalog');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "credential_challenges" TO veilcommerce_app, veilcommerce_service;
--> statement-breakpoint
COMMENT ON TABLE "credential_challenges" IS 'Tenant-scoped (store_id). Verifier challenges for one credential: public random value, the contract proof_record, status. Holds no holder secret. RLS: credential_challenges_tenant_isolation (permissive) AND credential_challenges_not_public_catalog (RESTRICTIVE). See COMMENT ON TABLE stores.';
