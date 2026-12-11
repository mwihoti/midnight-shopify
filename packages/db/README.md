# @veilcommerce/db

Drizzle schema, SQL migrations, DEMO/SEED DATA and tenant-aware repositories for VeilCommerce
(plan section 4). Consumed as TypeScript source (`exports` point at `src/index.ts`).

## Quick start

```bash
# from the repo root
docker compose -f infra/docker-compose.yml up -d postgres   # postgres:17, dev-only credentials
cp .env.example .env                                        # DATABASE_URL already matches compose
pnpm db:migrate                                             # apply packages/db/drizzle/*.sql
pnpm db:seed                                                # idempotent DEMO/SEED DATA
pnpm --filter @veilcommerce/db test                         # unit + integration tests
```

`DATABASE_URL` is read from the environment, falling back to the repo-root `.env`. Only that one
variable is required for `migrate`/`seed`, so CI can run them with nothing else configured.

### Scripts

| Script                          | What it does                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `pnpm db:generate` / `generate` | `drizzle-kit generate` – diff `src/schema/**` against the last snapshot into `drizzle/`                |
| `pnpm db:migrate` / `migrate`   | `tsx src/migrate.ts` – apply pending migrations (drizzle-orm migrator, `drizzle.__drizzle_migrations`) |
| `pnpm db:seed` / `seed`         | `tsx src/seed.ts` – upsert DEMO/SEED DATA; refuses when `APP_ENV=production`                           |
| `studio`                        | `drizzle-kit studio` against `DATABASE_URL`                                                            |

Hand-written migrations: `pnpm --filter @veilcommerce/db exec drizzle-kit generate --custom --name <slug>`
creates an empty journaled SQL file. `drizzle/0001_rls_tenant_roles.sql`,
`drizzle/0002_rls_identity_public_read.sql` and `drizzle/0003_rls_store_writes_by_role.sql` are
three of these. `drizzle/0004_hushh_provider.sql` (Pay with Hushh: `payment_provider` value
`hushh`, `payment_accounts.settlement_config`, `payment_attempts.provider_data`, CHECK
`payment_attempts_hushh_no_mainnet_check`) was generated from the schema diff with
`drizzle-kit generate --name hushh_provider` and then hand-edited (`ADD VALUE IF NOT EXISTS`,
`COMMENT ON`), so its snapshot matches `src/schema` and a later `generate` reports no changes.
Migrations are committed and applied in journal order; never edit an applied migration.
Note for migrations that add an enum value: the migrator runs pending files in one transaction,
so a CHECK in the same file must compare `column::text <> 'label'` rather than use the new enum
literal (Postgres 55P04).

## Schema conventions

- `uuid` primary keys (`gen_random_uuid()`), `timestamptz` everywhere (compose pins the server
  to UTC), `bigint` integer minor units for fiat, exact `numeric(38,18)` strings for crypto
  amounts – never floats.
- State-machine enums (`order_status`, `payment_status`, `credential_status`, `refund_status`)
  are generated from `@veilcommerce/shared` so the database and the transition guards agree.
- Uniqueness: global `stores.slug`; `(store_id, slug)` on products; `(provider, provider_invoice_id)`
  on payment attempts; `(provider, account_ref, event_id)` on webhook events; `(org_id, user_id)`
  on memberships; `outbox_jobs.dedupe_key`; `download_tokens.token_hash`;
  `(order_item_id, sequence_no)` on entitlements (duplicate settlement cannot mint extra units).
- PII is explicit: `users.email`, `orders.customer_email_encrypted` (+ keyed blind index
  `customer_email_hash`). `privacy_credentials` holds only an opaque commitment and chain refs,
  never the holder secret; `download_tokens` holds only a hash; `payment_accounts.secret_ref` is
  a pointer into encrypted secret storage, not the secret.
- Provider jsonb columns (0004): `payment_accounts.settlement_config` is merchant-edited,
  non-secret provider configuration (e.g. Hushh recipient name + NIGHT rate);
  `payment_attempts.provider_data` is the adapter's `Invoice.providerData` (e.g. Hushh rho /
  commitment for merchant claim recovery) - sensitive, never logged, never returned publicly,
  never raw provider payloads or API keys. Hushh attempts whose `network` contains `mainnet`
  (case-insensitive) are refused by CHECK.

## Tenancy and the RLS model

**The store is the tenant.** Every store-scoped table carries `store_id`, denormalised onto child
tables and pinned by composite foreign keys `(child_ref, store_id) -> parent(id, store_id)`, so an
`order_item` cannot reference a product from another store even if application code is wrong.
`store_id` is derived on the server from the verified identity (Supabase JWT -> `users` ->
`memberships` -> `stores`), **never** from a client body, query string or header.

Row-level security is defence in depth on top of that (plan section 4):

```ts
import { createDb, withStoreScope, withServiceScope, productsRepository } from '@veilcommerce/db';

const handle = createDb(env.DATABASE_URL);

// Request handler: storeId comes from the authenticated request context.
const products = await withStoreScope(handle, ctx.storeId, (scope) =>
  productsRepository.list(scope, { status: 'published' }),
);
```

`withStoreScope` opens a transaction, runs `SET LOCAL ROLE veilcommerce_app` and
`set_config('app.current_store_id', <uuid>, true)`. Every store policy is
`store_id = veilcommerce_current_store_id()` (`id = ...` on `stores`) for both `USING` and
`WITH CHECK`, so the app role can neither read nor write another tenant's rows. Both settings are
transaction-local, which keeps pooled connections clean.

Two more app-role scopes exist for the paths that run _before_ a store scope does
(`drizzle/0002_rls_identity_public_read.sql`, write rules refined by
`drizzle/0003_rls_store_writes_by_role.sql`), so neither needs the RLS-bypassing service role:

| Helper                                | Setting                     | What the app role can see / do                                                                                                                                                                                                                                                                                               |
| ------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `withStoreScope(handle, storeId, fn)` | `app.current_store_id`      | Exactly one tenant's rows in every store-scoped table (read + write).                                                                                                                                                                                                                                                        |
| `withUserScope(handle, userId, fn)`   | `app.current_user_id`       | Own `users` row (all commands) + same-organisation members (read); own `organizations` (members read, owner writes) and their `memberships`; the organisation's `stores`: every member reads, only managers (membership role `owner`/`admin`, or `organizations.owner_id`) insert/update/delete. No store-scoped child rows. |
| `withPublicScope(handle, fn)`         | none                        | `stores` with `status = 'published'`, read-only (storefront slug -> `storeId`). Nothing else.                                                                                                                                                                                                                                |
| `withServiceScope(handle, fn)`        | role `veilcommerce_service` | Everything (BYPASSRLS). Platform paths only, see below.                                                                                                                                                                                                                                                                      |

Policies are permissive (OR-combined), so a user scope also SELECTs other merchants' _published_
stores (public data by definition). Repositories therefore filter explicitly
(`storesRepository.listForUser` joins `memberships`); **RLS is the backstop, not the query**.

Tables under RLS: all sixteen (`RLS_TABLES`). `TENANT_TABLES` (`stores, products, product_assets,
payment_accounts, orders, order_items, payment_attempts, webhook_events, entitlements,
download_tokens, privacy_credentials, outbox_jobs, audit_events`) are keyed on the store;
`IDENTITY_TABLES` (`users`, `organizations`, `memberships`) on the user. Rows whose `store_id` is
`NULL` (platform-level webhook/outbox/audit rows) are visible only to the service role. The
integration tests assert each boundary (cross-tenant read/write, cross-user PII read, cross-org store
and membership inserts all fail or return zero rows).

### Roles

| Role                   | Attributes          | Purpose                                                              |
| ---------------------- | ------------------- | -------------------------------------------------------------------- |
| `veilcommerce_app`     | `NOLOGIN`           | Subject to RLS. Assumed by `withStoreScope` for every request path.  |
| `veilcommerce_service` | `NOLOGIN BYPASSRLS` | Bypasses RLS. Assumed by `withServiceScope` for platform-level work. |

The migration grants both roles to the user that runs it (dev superuser / CI user) so `SET ROLE`
works locally. Real deployments create their own `LOGIN` users and grant membership explicitly
(`GRANT veilcommerce_app TO api_user; GRANT veilcommerce_service TO worker_user;`); no passwords
live in migrations. The migrating user needs `CREATEROLE` (or superuser) the first time.

### Service-role warning

`withServiceScope` / `veilcommerce_service` is **cross-tenant by design**. Anything running under
it can read and modify every merchant's data. It exists for code paths that are platform-level by
definition – webhook ingress before the tenant is known, the outbox worker, reconciliation,
admin tooling and the seed – and nowhere else. Rules:

1. Never hand a `ServiceScope` to request handlers or anything that takes client input.
2. Even under the service role, filter by `store_id` explicitly as soon as the tenant is known.
3. Every new call site is a review item; the integration tests assert that the role really does
   bypass RLS so this capability is never silent.

Table owners and superusers also bypass RLS (Postgres semantics; `FORCE ROW LEVEL SECURITY` is
intentionally not used so migrations and operator `psql` sessions keep working). Application code
must therefore always go through `withStoreScope`/`withServiceScope`, never query on the raw owner
connection.

## Seed data

`src/seeding.ts` upserts, with fixed `de000000-…` UUIDs so re-runs are no-ops:

- user `demo-merchant@example.com`, organisation "DEMO/SEED DATA - Demo Prints Co."
- store `demo-prints` (published, USD) with product `printable-weekly-planner`, `price_minor = 500`
  (USD 5.00) and a placeholder asset record pointing at an object key that does not exist in any bucket
- store `demo-drafts` (draft) with one draft product

Every row is labelled "DEMO/SEED DATA". No payment accounts, orders or credentials are seeded.

## Tests

- `src/index.test.ts` – schema-only checks, no database.
- `src/db.integration.test.ts` – creates a throw-away database on `DATABASE_URL`, migrates from
  scratch (twice), seeds twice, exercises the unique/CHECK/composite-FK constraints, verifies that
  the app role is isolated per store and that the service role bypasses RLS, then drops the
  database. Skips with a loud banner if Postgres is unreachable; CI must provide the service.

## Not in M0

Store creation, public storefront resolution by slug, product CRUD/validation, order and payment
writes, outbox consumption and encryption of PII columns are M1+ and live in the API/worker
packages; this package only provides the schema and the scoping contract they must use.
