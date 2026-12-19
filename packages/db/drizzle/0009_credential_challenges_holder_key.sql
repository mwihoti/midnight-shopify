CREATE TYPE "public"."credential_challenge_status" AS ENUM('issued', 'verified', 'expired');--> statement-breakpoint
CREATE TABLE "credential_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"entitlement_id" uuid NOT NULL,
	"credential_id" uuid NOT NULL,
	"challenge" text NOT NULL,
	"epoch" bigint DEFAULT 1 NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"proof_record" text NOT NULL,
	"status" "credential_challenge_status" DEFAULT 'issued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"verified_at" timestamp with time zone,
	CONSTRAINT "credential_challenges_challenge_unique" UNIQUE("challenge"),
	CONSTRAINT "credential_challenges_challenge_hex_check" CHECK ("credential_challenges"."challenge" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "credential_challenges_proof_record_hex_check" CHECK ("credential_challenges"."proof_record" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "credential_challenges_epoch_positive_check" CHECK ("credential_challenges"."epoch" > 0)
);
--> statement-breakpoint
ALTER TABLE "privacy_credentials" ADD COLUMN "holder_public_key" text;--> statement-breakpoint
ALTER TABLE "privacy_credentials" ADD CONSTRAINT "privacy_credentials_id_store_id_unique" UNIQUE("id","store_id");--> statement-breakpoint
ALTER TABLE "credential_challenges" ADD CONSTRAINT "credential_challenges_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credential_challenges" ADD CONSTRAINT "credential_challenges_credential_store_fk" FOREIGN KEY ("credential_id","store_id") REFERENCES "public"."privacy_credentials"("id","store_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credential_challenges_credential_id_status_idx" ON "credential_challenges" USING btree ("credential_id","status");--> statement-breakpoint
ALTER TABLE "privacy_credentials" ADD CONSTRAINT "privacy_credentials_holder_public_key_hex_check" CHECK ("privacy_credentials"."holder_public_key" IS NULL OR "privacy_credentials"."holder_public_key" ~ '^[0-9a-f]{64}$');