-- Row-level security for credential_claim_challenges (M6, THREAT_MODEL T11), modelled on
-- 0010_rls_credential_challenges. Tenant-scoped by store_id; the storefront public_catalog scope
-- must never read a claim nonce (the claim routes run under the service scope, same as the
-- verifier-challenge routes).

ALTER TABLE "credential_claim_challenges" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "credential_claim_challenges_tenant_isolation" ON "credential_claim_challenges" FOR ALL TO veilcommerce_app
  USING ("store_id" = veilcommerce_current_store_id()) WITH CHECK ("store_id" = veilcommerce_current_store_id());
--> statement-breakpoint
CREATE POLICY "credential_claim_challenges_not_public_catalog" ON "credential_claim_challenges"
  AS RESTRICTIVE FOR ALL TO veilcommerce_app
  USING (veilcommerce_scope_kind() <> 'public_catalog')
  WITH CHECK (veilcommerce_scope_kind() <> 'public_catalog');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "credential_claim_challenges" TO veilcommerce_app, veilcommerce_service;
--> statement-breakpoint
COMMENT ON TABLE "credential_claim_challenges" IS 'Tenant-scoped (store_id). Server-issued one-time nonces a holder signs over to claim a credential (THREAT_MODEL T11): random public value, deadline, consumed_at. Holds no holder secret. RLS: credential_claim_challenges_tenant_isolation (permissive) AND credential_claim_challenges_not_public_catalog (RESTRICTIVE). See COMMENT ON TABLE stores.';
