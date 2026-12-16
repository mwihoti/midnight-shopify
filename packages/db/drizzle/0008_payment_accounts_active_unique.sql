-- At most one ACTIVE payment_accounts row per (store, provider) (M3 design). A partial unique
-- index, not a table CONSTRAINT, because Postgres UNIQUE constraints do not support WHERE:
-- `pending` / `disabled` rows are unconstrained; a merchant must disable the current active
-- account before activating a replacement for the same provider.
CREATE UNIQUE INDEX IF NOT EXISTS "payment_accounts_store_id_provider_active_unique" ON "payment_accounts" USING btree ("store_id","provider") WHERE "payment_accounts"."status" = 'active';
