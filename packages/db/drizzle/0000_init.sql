CREATE TYPE "public"."audit_actor_type" AS ENUM('user', 'service', 'system');--> statement-breakpoint
CREATE TYPE "public"."credential_status" AS ENUM('unclaimed', 'issuing', 'active', 'revoked', 'issue_failed');--> statement-breakpoint
CREATE TYPE "public"."entitlement_state" AS ENUM('active', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."membership_role" AS ENUM('owner', 'admin', 'member');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('pending_payment', 'paid', 'fulfilled', 'expired', 'cancelled', 'payment_exception');--> statement-breakpoint
CREATE TYPE "public"."outbox_status" AS ENUM('pending', 'processing', 'succeeded', 'failed', 'dead');--> statement-breakpoint
CREATE TYPE "public"."payment_account_status" AS ENUM('pending', 'active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."payment_provider" AS ENUM('fake', 'coinbase', 'btcpay');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('created', 'pending', 'settled', 'expired', 'failed', 'exception');--> statement-breakpoint
CREATE TYPE "public"."product_status" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."refund_status" AS ENUM('none', 'refund_pending', 'refunded', 'refund_rejected');--> statement-breakpoint
CREATE TYPE "public"."store_status" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "membership_role" DEFAULT 'member' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memberships_org_id_user_id_unique" UNIQUE("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auth_user_id" uuid NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "users_auth_user_id_unique" UNIQUE("auth_user_id"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "stores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"status" "store_status" DEFAULT 'draft' NOT NULL,
	"theme_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"currency" char(3) DEFAULT 'USD' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "stores_slug_unique" UNIQUE("slug"),
	CONSTRAINT "stores_currency_iso4217_check" CHECK ("stores"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "product_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"object_key" text NOT NULL,
	"version" integer NOT NULL,
	"content_hash" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"content_type" text DEFAULT 'application/octet-stream' NOT NULL,
	"file_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_assets_product_id_version_unique" UNIQUE("product_id","version"),
	CONSTRAINT "product_assets_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "product_assets_id_store_id_unique" UNIQUE("id","store_id"),
	CONSTRAINT "product_assets_version_positive_check" CHECK ("product_assets"."version" > 0),
	CONSTRAINT "product_assets_size_nonnegative_check" CHECK ("product_assets"."size_bytes" >= 0),
	CONSTRAINT "product_assets_content_hash_sha256_check" CHECK ("product_assets"."content_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"price_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"status" "product_status" DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "products_store_id_slug_unique" UNIQUE("store_id","slug"),
	CONSTRAINT "products_id_store_id_unique" UNIQUE("id","store_id"),
	CONSTRAINT "products_price_minor_nonnegative_check" CHECK ("products"."price_minor" >= 0),
	CONSTRAINT "products_currency_iso4217_check" CHECK ("products"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"asset_version" integer NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"title_snapshot" text NOT NULL,
	"unit_price_minor_snapshot" bigint NOT NULL,
	"currency_snapshot" char(3) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_items_id_store_id_unique" UNIQUE("id","store_id"),
	CONSTRAINT "order_items_quantity_positive_check" CHECK ("order_items"."quantity" > 0),
	CONSTRAINT "order_items_asset_version_positive_check" CHECK ("order_items"."asset_version" > 0),
	CONSTRAINT "order_items_unit_price_nonnegative_check" CHECK ("order_items"."unit_price_minor_snapshot" >= 0),
	CONSTRAINT "order_items_currency_iso4217_check" CHECK ("order_items"."currency_snapshot" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"customer_email_encrypted" text NOT NULL,
	"customer_email_hash" text NOT NULL,
	"total_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"status" "order_status" DEFAULT 'pending_payment' NOT NULL,
	"refund_status" "refund_status" DEFAULT 'none' NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"fulfilled_at" timestamp with time zone,
	CONSTRAINT "orders_store_id_idempotency_key_unique" UNIQUE("store_id","idempotency_key"),
	CONSTRAINT "orders_id_store_id_unique" UNIQUE("id","store_id"),
	CONSTRAINT "orders_total_minor_nonnegative_check" CHECK ("orders"."total_minor" >= 0),
	CONSTRAINT "orders_currency_iso4217_check" CHECK ("orders"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "payment_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"external_account_ref" text NOT NULL,
	"status" "payment_account_status" DEFAULT 'pending' NOT NULL,
	"secret_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_accounts_provider_external_ref_unique" UNIQUE("provider","external_account_ref"),
	CONSTRAINT "payment_accounts_id_store_id_unique" UNIQUE("id","store_id")
);
--> statement-breakpoint
CREATE TABLE "payment_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"payment_account_id" uuid,
	"provider" "payment_provider" NOT NULL,
	"provider_invoice_id" text NOT NULL,
	"expected_amount" numeric(38, 18) NOT NULL,
	"settled_amount" numeric(38, 18),
	"asset" text NOT NULL,
	"network" text NOT NULL,
	"status" "payment_status" DEFAULT 'created' NOT NULL,
	"idempotency_key" text NOT NULL,
	"checkout_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "payment_attempts_provider_invoice_unique" UNIQUE("provider","provider_invoice_id"),
	CONSTRAINT "payment_attempts_store_id_idempotency_key_unique" UNIQUE("store_id","idempotency_key"),
	CONSTRAINT "payment_attempts_expected_amount_positive_check" CHECK ("payment_attempts"."expected_amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"account_ref" text NOT NULL,
	"event_id" text NOT NULL,
	"store_id" uuid,
	"event_type" text NOT NULL,
	"payload_digest" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"processing_error" text,
	CONSTRAINT "webhook_events_provider_account_event_unique" UNIQUE("provider","account_ref","event_id"),
	CONSTRAINT "webhook_events_payload_digest_sha256_check" CHECK ("webhook_events"."payload_digest" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "download_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"entitlement_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"max_uses" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "download_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "download_tokens_use_count_nonnegative_check" CHECK ("download_tokens"."use_count" >= 0),
	CONSTRAINT "download_tokens_max_uses_positive_check" CHECK ("download_tokens"."max_uses" > 0),
	CONSTRAINT "download_tokens_use_count_within_max_check" CHECK ("download_tokens"."use_count" <= "download_tokens"."max_uses"),
	CONSTRAINT "download_tokens_token_hash_sha256_check" CHECK ("download_tokens"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "entitlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"sequence_no" integer DEFAULT 1 NOT NULL,
	"owner_binding" text NOT NULL,
	"state" "entitlement_state" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "entitlements_order_item_id_sequence_no_unique" UNIQUE("order_item_id","sequence_no"),
	CONSTRAINT "entitlements_id_store_id_unique" UNIQUE("id","store_id"),
	CONSTRAINT "entitlements_sequence_no_positive_check" CHECK ("entitlements"."sequence_no" > 0),
	CONSTRAINT "entitlements_revoked_consistency_check" CHECK (("entitlements"."state" = 'revoked') = ("entitlements"."revoked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "privacy_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"entitlement_id" uuid NOT NULL,
	"commitment" text,
	"contract_address" text,
	"network_id" text,
	"status" "credential_status" DEFAULT 'unclaimed' NOT NULL,
	"issue_tx_ref" text,
	"revoke_tx_ref" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"issued_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "privacy_credentials_entitlement_id_unique" UNIQUE("entitlement_id"),
	CONSTRAINT "privacy_credentials_commitment_unique" UNIQUE("contract_address","commitment"),
	CONSTRAINT "privacy_credentials_attempts_nonnegative_check" CHECK ("privacy_credentials"."attempts" >= 0),
	CONSTRAINT "privacy_credentials_no_mainnet_check" CHECK ("privacy_credentials"."network_id" IS NULL OR "privacy_credentials"."network_id" NOT LIKE '%mainnet%')
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid,
	"org_id" uuid,
	"actor_type" "audit_actor_type" NOT NULL,
	"actor_id" uuid,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "outbox_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 10 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"locked_by" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "outbox_jobs_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "outbox_jobs_attempts_nonnegative_check" CHECK ("outbox_jobs"."attempts" >= 0),
	CONSTRAINT "outbox_jobs_max_attempts_positive_check" CHECK ("outbox_jobs"."max_attempts" > 0)
);
--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "stores_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_assets" ADD CONSTRAINT "product_assets_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_assets" ADD CONSTRAINT "product_assets_product_store_fk" FOREIGN KEY ("product_id","store_id") REFERENCES "public"."products"("id","store_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_store_fk" FOREIGN KEY ("order_id","store_id") REFERENCES "public"."orders"("id","store_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_product_store_fk" FOREIGN KEY ("product_id","store_id") REFERENCES "public"."products"("id","store_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_accounts" ADD CONSTRAINT "payment_accounts_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_order_store_fk" FOREIGN KEY ("order_id","store_id") REFERENCES "public"."orders"("id","store_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_account_store_fk" FOREIGN KEY ("payment_account_id","store_id") REFERENCES "public"."payment_accounts"("id","store_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "download_tokens" ADD CONSTRAINT "download_tokens_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "download_tokens" ADD CONSTRAINT "download_tokens_entitlement_store_fk" FOREIGN KEY ("entitlement_id","store_id") REFERENCES "public"."entitlements"("id","store_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entitlements" ADD CONSTRAINT "entitlements_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entitlements" ADD CONSTRAINT "entitlements_order_item_store_fk" FOREIGN KEY ("order_item_id","store_id") REFERENCES "public"."order_items"("id","store_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_credentials" ADD CONSTRAINT "privacy_credentials_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_credentials" ADD CONSTRAINT "privacy_credentials_entitlement_store_fk" FOREIGN KEY ("entitlement_id","store_id") REFERENCES "public"."entitlements"("id","store_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_jobs" ADD CONSTRAINT "outbox_jobs_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memberships_user_id_idx" ON "memberships" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "organizations_owner_id_idx" ON "organizations" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "stores_org_id_idx" ON "stores" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "stores_status_idx" ON "stores" USING btree ("status");--> statement-breakpoint
CREATE INDEX "product_assets_store_id_product_id_idx" ON "product_assets" USING btree ("store_id","product_id");--> statement-breakpoint
CREATE INDEX "products_store_id_status_idx" ON "products" USING btree ("store_id","status");--> statement-breakpoint
CREATE INDEX "order_items_store_id_order_id_idx" ON "order_items" USING btree ("store_id","order_id");--> statement-breakpoint
CREATE INDEX "order_items_store_id_product_id_idx" ON "order_items" USING btree ("store_id","product_id");--> statement-breakpoint
CREATE INDEX "orders_store_id_status_idx" ON "orders" USING btree ("store_id","status");--> statement-breakpoint
CREATE INDEX "orders_store_id_created_at_idx" ON "orders" USING btree ("store_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_store_id_customer_email_hash_idx" ON "orders" USING btree ("store_id","customer_email_hash");--> statement-breakpoint
CREATE INDEX "orders_status_expires_at_idx" ON "orders" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "payment_accounts_store_id_provider_idx" ON "payment_accounts" USING btree ("store_id","provider");--> statement-breakpoint
CREATE INDEX "payment_attempts_store_id_order_id_idx" ON "payment_attempts" USING btree ("store_id","order_id");--> statement-breakpoint
CREATE INDEX "payment_attempts_status_expires_at_idx" ON "payment_attempts" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "webhook_events_store_id_received_at_idx" ON "webhook_events" USING btree ("store_id","received_at");--> statement-breakpoint
CREATE INDEX "webhook_events_unprocessed_idx" ON "webhook_events" USING btree ("received_at") WHERE "webhook_events"."processed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "download_tokens_store_id_entitlement_id_idx" ON "download_tokens" USING btree ("store_id","entitlement_id");--> statement-breakpoint
CREATE INDEX "download_tokens_expires_at_idx" ON "download_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "entitlements_store_id_owner_binding_idx" ON "entitlements" USING btree ("store_id","owner_binding");--> statement-breakpoint
CREATE INDEX "entitlements_store_id_state_idx" ON "entitlements" USING btree ("store_id","state");--> statement-breakpoint
CREATE INDEX "privacy_credentials_store_id_status_idx" ON "privacy_credentials" USING btree ("store_id","status");--> statement-breakpoint
CREATE INDEX "audit_events_store_id_created_at_idx" ON "audit_events" USING btree ("store_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_events_org_id_created_at_idx" ON "audit_events" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_events_actor_id_idx" ON "audit_events" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "audit_events_resource_idx" ON "audit_events" USING btree ("resource_type","resource_id");--> statement-breakpoint
CREATE INDEX "outbox_jobs_status_next_attempt_at_idx" ON "outbox_jobs" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "outbox_jobs_store_id_idx" ON "outbox_jobs" USING btree ("store_id");--> statement-breakpoint
CREATE INDEX "outbox_jobs_event_id_idx" ON "outbox_jobs" USING btree ("event_id");