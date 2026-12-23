CREATE TABLE "credential_claim_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"entitlement_id" uuid NOT NULL,
	"challenge" text NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credential_claim_challenges_challenge_unique" UNIQUE("challenge"),
	CONSTRAINT "credential_claim_challenges_challenge_hex_check" CHECK ("credential_claim_challenges"."challenge" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "credential_claim_challenges" ADD CONSTRAINT "credential_claim_challenges_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credential_claim_challenges" ADD CONSTRAINT "credential_claim_challenges_entitlement_store_fk" FOREIGN KEY ("entitlement_id","store_id") REFERENCES "public"."entitlements"("id","store_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credential_claim_challenges_entitlement_id_idx" ON "credential_claim_challenges" USING btree ("entitlement_id");