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

| Script                                        | What it does                                                                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `pnpm db:generate` / `generate`               | `drizzle-kit generate` – diff `src/schema/**` against the last snapshot into `drizzle/`                                       |
| `pnpm db:migrate` / `migrate`                 | `tsx src/migrate.ts` – apply pending migrations (drizzle-orm migrator, `drizzle.__drizzle_migrations`)                        |
| `pnpm db:seed` / `seed`                       | `tsx src/seed.ts` – upsert DEMO/SEED DATA; refuses when `APP_ENV=production`                                                  |
| `pnpm db:provision-roles` / `provision-roles` | `tsx scripts/provision-login-roles.ts` – create/update the `veilcommerce_api` / `veilcommerce_worker` LOGIN roles (see Roles) |
| `studio`                                      | `drizzle-kit studio` against `DATABASE_URL`                                                                                   |

The root aliases (`db:generate`, `db:migrate`, `db:seed`, `db:provision-roles`) are thin wrappers
around the package scripts; `studio` has no root alias, run it with
`pnpm --filter @veilcommerce/db studio`.

Hand-written migrations: `pnpm --filter @veilcommerce/db exec drizzle-kit generate --custom --name <slug>`
creates an empty journaled SQL file. `drizzle/0001_rls_tenant_roles.sql`,
`drizzle/0002_rls_identity_public_read.sql` and `drizzle/0003_rls_store_writes_by_role.sql` are
three of these. `drizzle/0004_hushh_provider.sql` (Pay with Hushh: `payment_provider` value
`hushh`, `payment_accounts.settlement_config`, `payment_attempts.provider_data`, CHECK
`payment_attempts_hushh_no_mainnet_check`) was generated from the schema diff with
`drizzle-kit generate --name hushh_provider` and then hand-edited (`ADD VALUE IF NOT EXISTS`,
`COMMENT ON`), so its snapshot matches `src/schema` and a later `generate` reports no changes.
`drizzle/0005_accounts_sessions.sql` (M1, ADR-0011: tables `user_credentials` and `sessions`,
`stores.description` / `stores.support_email`) followed the same recipe
(`drizzle-kit generate --name accounts_sessions`, then RLS, the two SECURITY DEFINER lookups,
grants and comments added by hand), and so did
`drizzle/0006_catalog_assets_public_scope.sql` (M2, ADR-0012: the `asset_state` enum and the upload
quarantine columns on `product_assets`, `veilcommerce_scope_kind()`,
`veilcommerce_published_asset_metadata()`, the RESTRICTIVE `*_not_public_catalog` policies and
`audit_events_org_member_insert`). Seven migrations in total; a
fresh database applies all of them in one transaction. Migrations are committed and applied in
journal order; never edit an applied migration.
Note for migrations that add an enum value: the migrator runs pending files in one transaction,
so a CHECK in the same file must compare `column::text <> 'label'` rather than use the new enum
literal (Postgres 55P04). A brand-new enum type created in the same file is fine, which is why
0006's CHECKs compare `state <> 'verified'` directly.

Note on `--custom`: `docs/M2_DESIGN.md` §5 asks for `drizzle-kit generate --custom` for 0006, and
that is **not** what was used. `--custom` writes `drizzle/meta/0006_snapshot.json` as a byte copy of
the previous snapshot, so the next `drizzle-kit generate` would emit a second migration for the same
columns. Use `--custom` only for migrations that change no table (0001, 0002, 0003); when a
migration both changes `src/schema` and needs hand-written RLS, generate from the diff and append.
`pnpm --filter @veilcommerce/db exec drizzle-kit check` and a dry `generate` both have to stay quiet
afterwards.

## Schema conventions

- `uuid` primary keys (`gen_random_uuid()`), `timestamptz` everywhere (compose pins the server
  to UTC), `bigint` integer minor units for fiat, exact `numeric(38,18)` strings for crypto
  amounts – never floats.
- State-machine enums (`order_status`, `payment_status`, `credential_status`, `refund_status`)
  are generated from `@veilcommerce/shared` so the database and the transition guards agree.
- Uniqueness: global `stores.slug`; `(store_id, slug)` on products; `(provider, provider_invoice_id)`
  on payment attempts; `(provider, account_ref, event_id)` on webhook events; `(org_id, user_id)`
  on memberships; `users.email`, `users.auth_user_id`; `sessions.token_hash`;
  `outbox_jobs.dedupe_key`; `download_tokens.token_hash`;
  `(order_item_id, sequence_no)` on entitlements (duplicate settlement cannot mint extra units).
- PII is explicit: `users.email`, `orders.customer_email_encrypted` (+ keyed blind index
  `customer_email_hash`). `privacy_credentials` holds only an opaque commitment and chain refs,
  never the holder secret; `download_tokens` holds only a hash; `payment_accounts.secret_ref` is
  a pointer into encrypted secret storage, not the secret.
- Built-in accounts (0005, ADR-0011): `user_credentials.password_hash` is an scrypt string
  (`scrypt$<N>$<r>$<p>$<salt_b64>$<hash_b64>`, computed by the API), never a password;
  `sessions.token_hash` is the hex SHA-256 of the cookie token, never the token.
  `users.auth_user_id` now means "identity-provider subject" (a random UUID for built-in accounts).
  `stores.description` (<= 500 chars) and `stores.support_email` are nullable public storefront copy.
- Provider jsonb columns (0004): `payment_accounts.settlement_config` is merchant-edited,
  non-secret provider configuration (e.g. Hushh recipient name + NIGHT rate);
  `payment_attempts.provider_data` is the adapter's `Invoice.providerData` (e.g. Hushh rho /
  commitment for merchant claim recovery) - sensitive, never logged, never returned publicly,
  never raw provider payloads or API keys. Hushh attempts whose `network` contains `mainnet`
  (case-insensitive) are refused by CHECK.
- Upload quarantine (0006, M2, ADR-0012): `product_assets.state` is `pending` -> `verified` |
  `quarantined`. `content_hash` and `size_bytes` are nullable because they are unknown while an
  intent is outstanding, and `product_assets_verified_requires_hash_and_size_check` restores the
  guarantee for `verified` rows; the SHA-256 pattern CHECK still applies to every digest that is
  present (`NULL ~ pattern` is NULL, which satisfies a CHECK). `quarantine_reason` holds a reason
  code only, never bytes or a filename, and is refused on a row that is not `quarantined`.
  `version` is monotonic per product but **not gapless** - an abandoned intent burns a number
  because the object key is fixed before the bytes are uploaded. This is byte verification, **not
  malware scanning**: a signature-correct PDF carrying a malicious payload is `verified` (M6 item).

## Tenancy and the RLS model

**The store is the tenant.** Every store-scoped table carries `store_id`, denormalised onto child
tables and pinned by composite foreign keys `(child_ref, store_id) -> parent(id, store_id)`, so an
`order_item` cannot reference a product from another store even if application code is wrong.
`store_id` is derived on the server from the verified identity (session cookie ->
`veilcommerce_session_user_id()` -> `users` -> `memberships` -> `stores`), **never** from a client
body, query string or header.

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

| Helper                                      | Setting                                                      | What the app role can see / do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `withStoreScope(handle, storeId, fn)`       | `app.current_store_id`                                       | Exactly one tenant's rows in every store-scoped table (read + write).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `withUserScope(handle, userId, fn)`         | `app.current_user_id`                                        | Own `users` row (all commands) + same-organisation members (read); own `user_credentials` and `sessions` (all commands, 0005); own `organizations` (members read, owner writes) and their `memberships`; the organisation's `stores`: every member reads, only managers (membership role `owner`/`admin`, or `organizations.owner_id`) insert/update/delete. No store-scoped child rows.                                                                                                                                                                                                                                                                                                                           |
| `withPublicScope(handle, fn)`               | none                                                         | `stores` with `status = 'published'`, read-only (storefront slug -> `storeId`), plus the two SECURITY DEFINER identity lookups `veilcommerce_login_lookup(email)` and `veilcommerce_session_user_id(token_hash)` (0005, reviewed call sites below). Nothing else.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `withPublicStoreScope(handle, storeId, fn)` | `app.current_store_id` + `app.scope_kind = 'public_catalog'` | The anonymous storefront (M2, 0006). The scoped store's `products` - **and nothing else**: the RESTRICTIVE `*_not_public_catalog` policies remove `product_assets` (object keys!), `orders`, `order_items`, `payment_accounts`, `payment_attempts`, `entitlements`, `download_tokens`, `webhook_events`, `privacy_credentials`, `outbox_jobs` and `audit_events` from the transaction for read **and** write. The `status = 'published'` filter is still the repository's job: `publicCatalogRepository` is the only consumer and hard-codes it. The one thing it reaches behind a restrictive policy is the three-column `veilcommerce_published_asset_metadata` projection (see "Reviewed identity call sites"). |
| `withServiceScope(handle, fn)`              | role `veilcommerce_service`                                  | Everything (BYPASSRLS). Platform paths only, see below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Policies are permissive (OR-combined), so a user scope also SELECTs other merchants' _published_
stores (public data by definition). Repositories therefore filter explicitly
(`storesRepository.listForUser` joins `memberships` / `organizations.owner_id`); **RLS is the
backstop, not the query**.

Tables under RLS: all eighteen (`RLS_TABLES`). `TENANT_TABLES` (`stores, products, product_assets,
payment_accounts, orders, order_items, payment_attempts, webhook_events, entitlements,
download_tokens, privacy_credentials, outbox_jobs, audit_events`) are keyed on the store;
`IDENTITY_TABLES` (`users`, `organizations`, `memberships`, `user_credentials`, `sessions`) on the
user. Policies on the two 0005 tables: `user_credentials_self` and `sessions_self` (`FOR ALL`,
`user_id = veilcommerce_current_user_id()` for `USING` and `WITH CHECK`); the `stores` policy set is
unchanged from 0003.

**Restrictive policies (0006, M2).** A permissive policy grants; a restrictive one AND-s on top and
can only take away. Eleven tenant tables carry `<table>_not_public_catalog`
(`AS RESTRICTIVE FOR ALL TO veilcommerce_app`, `USING` and `WITH CHECK` both
`veilcommerce_scope_kind() <> 'public_catalog'`): every table in `TENANT_TABLES` except `stores` (a
published store row is public data) and `products` (the catalogue the storefront exists to read).
`docs/M2_DESIGN.md` §5.2 names seven of them; `webhook_events`, `privacy_credentials`, `outbox_jobs`
and `audit_events` were added because the rule is "the storefront scope reads the catalogue and
nothing else" - `audit_events` in particular starts carrying store and product lifecycle rows in
0006, and its tenant policy alone would have shown a buyer the merchant's whole trail.
`veilcommerce_scope_kind()` is NULL when unset, and `NULL <> 'public_catalog'` is NULL, so these
policies **fail closed**: `withStoreScope` and `withUserScope` both write
`app.scope_kind = 'tenant'` explicitly, and any future app-role path has to opt in the same way.
`audit_events` also gains `audit_events_org_member_insert` (`FOR INSERT`), the narrow permission
that lets `storesRepository` write a lifecycle row from a user scope, where
`veilcommerce_current_store_id()` is NULL; it requires `actor_id = veilcommerce_current_user_id()`
and a store in one of the caller's organisations. It is INSERT-only, so
`auditEventsRepository.recordForUser` deliberately does not use `RETURNING`.

Rows whose `store_id` is `NULL` (platform-level webhook/outbox/audit rows) are
visible only to the service role. The integration tests assert each boundary (cross-tenant
read/write, cross-user PII / credential / session read, cross-org store and membership inserts,
registration under a foreign user id all fail or return zero rows).

### Roles

| Role                   | Attributes                                        | Purpose                                                                                           |
| ---------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `veilcommerce_app`     | `NOLOGIN`                                         | Subject to RLS. Assumed by the scope helpers for every request path.                              |
| `veilcommerce_service` | `NOLOGIN BYPASSRLS`                               | Bypasses RLS. Assumed by `withServiceScope` for platform-level work.                              |
| `veilcommerce_api`     | `LOGIN NOINHERIT`, granted `veilcommerce_app`     | The HTTP API's `DATABASE_URL` login (Vercel). Owns nothing; can only `SET ROLE veilcommerce_app`. |
| `veilcommerce_worker`  | `LOGIN NOINHERIT`, granted `veilcommerce_service` | The worker / issuer `DATABASE_URL` login. Owns nothing; can only `SET ROLE veilcommerce_service`. |

The migration (0001) creates the two `NOLOGIN` roles and grants both to the user that runs it (dev
superuser / CI user) so `SET ROLE` works locally; the migrating user needs `CREATEROLE` (or
superuser) the first time. No passwords live in migrations.

The two `LOGIN` roles are created by `pnpm db:provision-roles` (or
`pnpm --filter @veilcommerce/db provision-roles`, the same script:
`scripts/provision-login-roles.ts`, library in `src/provisioning.ts`). It connects with
`DATABASE_URL` (the **owner / direct** URL, the one `db:migrate` uses), reads
`VEIL_API_DB_PASSWORD` / `VEIL_WORKER_DB_PASSWORD` (24+ characters of `[A-Za-z0-9_-]` so the URL
needs no escaping), creates or updates each role as
`LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION`, (re)grants the
membership, grants `USAGE ON SCHEMA drizzle` to `veilcommerce_app` when that schema exists, and
prints the resulting URLs with the password replaced by `***`. Passwords reach Postgres as bind
parameters and are quoted server-side (`format('%L')`), never interpolated. Re-running is the
rotation procedure. The integration test runs the same function with throw-away role names.

**Restricted-login check.** `assertRestrictedLogin(handle, { appEnv, logger?, allowMembershipOf? })`
(`src/client.ts`) refuses a `DATABASE_URL` login that could leave RLS behind on its own. It runs
three queries as the login itself (deliberately no scope helper) and returns a
`RestrictedLoginReport`:

- `pg_roles.rolsuper` / `rolbypassrls` for `current_user` -> `superuser`, `bypassRls`.
- Tables in schema `public` whose owner's privileges the login holds, directly or through an INHERIT
  membership (`pg_has_role(current_user, tableowner, 'USAGE')`) -> `ownedTables`, plus
  `inheritedOwner: true` when at least one of them is owned by some other role. An owner bypasses
  RLS, and an INHERIT member of the migrating role owns the tables for RLS purposes without
  `tableowner = current_user` ever being true.
- Any _other_ superuser / BYPASSRLS role the login is a member of, i.e. could reach with `SET ROLE`
  (`pg_has_role(current_user, role, 'MEMBER')`), minus `allowMembershipOf` -> `privilegedMemberships`.
  A `NOINHERIT` login granted `veilcommerce_service` passes the first two checks yet can `SET ROLE`
  out of RLS, so it is refused here. `allowMembershipOf` is empty by default (the API login may hold
  only `veilcommerce_app`); the worker / issuer, whose job is `SET ROLE veilcommerce_service`, passes
  `[SERVICE_ROLE]` - nothing that handles client input ever should.

`restricted` is true only when none of the three hits. On a hit `appEnv` decides: `local` logs one
warning through the given pino-style logger (optional, so CLI tools can call this without one) and
returns the report; **any other value** (`sandbox`, `production`, …) throws
`DATABASE_URL login must not be superuser, BYPASSRLS or table owner outside APP_ENV=local`
(`UNRESTRICTED_LOGIN_MESSAGE`) followed by `(<current_user>: <reasons>)`. `buildServer` calls it once
at startup before `/ready` goes green (`apps/api/src/server.ts`, skippable only by the unit-test
option) and is the only caller today; the worker and issuer must do the same once they open a
database connection in M4 (THREAT_MODEL T1). Because `SET LOCAL ROLE` is not a privilege boundary,
this check is what makes the RLS model hold on a real deployment.

### Reviewed identity call sites (SECURITY DEFINER)

Four functions run as the table owner and therefore bypass RLS exactly like the service role does.
Two exist so that login and cookie resolution - which by definition happen before a user is known -
never need `withServiceScope` in a request handler; the third is a policy helper; the fourth is the
buyer-visible asset projection. All are narrow by construction (one row, one session setting or a
three-column projection of one product, fixed, parameterised), have `EXECUTE` granted only to
`veilcommerce_app` and `veilcommerce_service` (`REVOKE ALL … FROM PUBLIC`), pin
`search_path = public, pg_temp`, and are the only callers listed here:

| Function                                                                 | Returns                                                                                                                     | Caller (the only one)                                                             |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `veilcommerce_login_lookup(p_email text)`                                | `(user_id, password_hash)` of a non-deleted account, by lower-cased e-mail                                                  | `accountsRepository.lookupLogin` under `withPublicScope`                          |
| `veilcommerce_session_user_id(p_token_hash text)`                        | `user_id` of a live session (not revoked, not expired, user not deleted), touching `last_seen_at` when older than 5 minutes | `sessionsRepository.resolveSession` under `withPublicScope`                       |
| `veilcommerce_scope_kind()` (0006, M2)                                   | `'tenant'` \| `'public_catalog'` \| NULL - the kind of app-role scope the transaction opened, from `app.scope_kind`         | the eleven `<table>_not_public_catalog` RESTRICTIVE policies                      |
| `veilcommerce_published_asset_metadata(p_store_id, p_product_id)` (0006) | `(file_name, size_bytes, content_type)` for one **published** product's **verified** assets, oldest version first           | `publicCatalogRepository.listPublishedAssetMetadata` under `withPublicStoreScope` |

Why each of the two 0006 functions is safe:

- `veilcommerce_scope_kind()` reads **no table at all**, so unlike the other three it cannot leak a
  row; it is SECURITY DEFINER with a pinned `search_path` only to follow this idiom, as every other
  function a policy consults does.
- `veilcommerce_published_asset_metadata(uuid, uuid)` exists because `product_assets_not_public_catalog`
  makes `product_assets` unreadable from a storefront transaction while `PublicProductDto.assets`
  still has to carry `{ fileName, sizeBytes, contentType }` (`docs/M2_DESIGN.md` §5.2.1). The
  rejected alternative was for the public route to open a tenant `withStoreScope` for that one
  projection, which would hand an anonymous request handler every draft product and every
  `object_key` of the tenant - the exact hole the restrictive policy closes. It is safe because it
  can return only the three columns in its `RETURNS TABLE` list (never `object_key` or
  `content_hash`); it re-checks `state = 'verified'` **and** `status = 'published'` in SQL, so no
  caller can widen it to a pending upload, a quarantined upload or an unpublished product; and
  because SECURITY DEFINER makes the arguments non-authoritative it additionally requires
  `store_id = veilcommerce_current_store_id()`, so a transaction scoped to one store cannot pass
  another store's id, and an unscoped transaction gets zero rows (`store_id = NULL` is NULL - it
  fails closed). The integration test asserts the `pg_proc` shape, the grants, the declared result
  columns, the cross-tenant refusal and that `product_assets` is still empty in the very
  transaction that calls it.

Adding a fifth function, or a second caller for any of them, is a review item, same as a new
service-role call site.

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
  (USD 5.00) and a placeholder asset record pointing at an object key that does not exist in any
  bucket. The asset is seeded `state = 'verified'` because the product is published and publishing
  requires a verified asset; the digest is the SHA-256 of the empty string, a visibly fake value
- store `demo-drafts` (draft) with one draft product

Every row is labelled "DEMO/SEED DATA". No payment accounts, orders or credentials are seeded.

## Repositories (`src/repositories/`)

Every function takes a scope object (`UserScope` / `PublicScope` / `StoreScope`) - never a raw
`db` handle and never a client-supplied tenant or user id. Client-facing outcomes are `AppError`s
from `@veilcommerce/shared`; everything else is a thrown driver error (bug or outage).

| Repository                | Function                                                                    | Scope        | Notes                                                                                                                                                                                                                                                                                 |
| ------------------------- | --------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accountsRepository`      | `registerAccount(scope, { userId, email, passwordHash, orgName })`          | user         | Inserts `users` (id = the pre-generated `userId` the caller used for `withUserScope`; a different id is refused by RLS, 42501), `user_credentials`, `organizations` (owner), `memberships` (`owner`). Duplicate e-mail -> `CONFLICT` `{ field: 'email' }`.                            |
|                           | `lookupLogin(scope, email)`                                                 | public       | `{ userId, passwordHash } \| null` via `veilcommerce_login_lookup`. The API verifies the hash (constant time; dummy scrypt on null).                                                                                                                                                  |
|                           | `getUser(scope)`                                                            | user         | `{ id, email, createdAt } \| null`.                                                                                                                                                                                                                                                   |
| `sessionsRepository`      | `createSession(scope, { tokenHash, expiresAt, userAgent? })`                | user         | `{ id }`; `userAgent` truncated to 256.                                                                                                                                                                                                                                               |
|                           | `resolveSession(scope, tokenHash)`                                          | public       | `userId \| null` via `veilcommerce_session_user_id` (null for revoked / expired / deleted user).                                                                                                                                                                                      |
|                           | `revokeSession(scope, tokenHash)` / `revokeAllSessions(scope)`              | user         | `boolean` / count of newly revoked rows.                                                                                                                                                                                                                                              |
| `organizationsRepository` | `listForUser(scope)`                                                        | user         | `[{ id, name, role, isOwner }]`; `role` is `owner` for `owner_id` or an owner membership, else the membership role.                                                                                                                                                                   |
|                           | `membershipRole(scope, orgId)` / `managerRole(scope, orgId)`                | user         | `MembershipRole \| null` / `'owner' \| 'admin' \| null` (null also when the org is not visible).                                                                                                                                                                                      |
| `storesRepository`        | `create(scope, { orgId, slug, name, currency? })`                           | user         | Draft store with the caller's `role`. Slug taken -> `CONFLICT` `{ field: 'slug' }`; RLS refusal (not a manager) -> `FORBIDDEN` `{ reason: 'rls' }`.                                                                                                                                   |
|                           | `getForUser(scope, storeId)` / `listForUser(scope)`                         | user         | `StoreWithRole \| null` / `StoreWithRole[]`. Hidden or foreign stores are simply `null` / absent (no existence leak).                                                                                                                                                                 |
|                           | `update(scope, storeId, patch)`                                             | user         | `name`, `description`, `supportEmail`, `themeJson`, `slug` (only until the first publish, see below), `status` (`ALLOWED_STORE_TRANSITIONS`; `published_at` set on the first publish, never rewritten). Member role -> `FORBIDDEN`; not visible -> `null`.                            |
|                           | `findPublishedBySlug(scope, slug)`                                          | public (any) | `PublicStoreRow \| null`: `id, slug, name, status, currency, description, supportEmail, themeJson, publishedAt` - never `org_id`.                                                                                                                                                     |
|                           | `get(scope)` / `updateTheme(scope, themeJson)`                              | store        | The scoped store itself.                                                                                                                                                                                                                                                              |
| `productsRepository`      | `list(scope, { status?, limit?, cursor? })`                                 | store        | `{ items, nextCursor }`, keyset-paginated on `(created_at, id)` ascending, max 100 per page. An unrecognised cursor is `VALIDATION_FAILED` `{ field: 'cursor' }`.                                                                                                                     |
|                           | `getById(scope, id)` / `getBySlug(scope, slug)`                             | store        | `ProductRow \| null`; another tenant's product is `null`, never an error.                                                                                                                                                                                                             |
|                           | `create(scope, { slug, title, description?, priceMinor }, actor?)`          | store        | Draft product. **`currency` comes from the scoped store**, never from the caller. Slug taken -> `CONFLICT` `{ field: 'slug' }`; a CHECK violation -> `VALIDATION_FAILED` `{ field }`.                                                                                                 |
|                           | `update(scope, id, patch, actor?)`                                          | store        | `title`, `description`, `priceMinor`, `slug` (only until the first publish). `currency` and `status` are not patchable here.                                                                                                                                                          |
|                           | `transition(scope, id, status, actor?)`                                     | store        | `ALLOWED_PRODUCT_TRANSITIONS`; publishing needs >= 1 `verified` asset or `UNPROCESSABLE` `{ reason: 'verified_asset_required' }`. `published_at` set on the first publish, never cleared. **No delete path** - archive only.                                                          |
|                           | `countVerifiedAssets(scope, productId)`                                     | store        | The publish precondition, as a number.                                                                                                                                                                                                                                                |
| `productAssetsRepository` | `nextVersion(scope, productId)`                                             | store        | `max(version) + 1` behind `SELECT … FROM products … FOR UPDATE`; `null` when the product is not visible. MUST be called in the same transaction as `createPending`.                                                                                                                   |
|                           | `createPending(scope, input, actor?)`                                       | store        | The `pending` row behind an upload intent. At most `MAX_ASSETS_PER_PRODUCT` (10) non-quarantined assets per product.                                                                                                                                                                  |
|                           | `markVerified(scope, id, { contentHash, sizeBytes, contentType? }, actor?)` | store        | `pending` -> `verified`. Any other state is `INVALID_STATE_TRANSITION`.                                                                                                                                                                                                               |
|                           | `markQuarantined(scope, id, reason, actor?)`                                | store        | `pending` -> `quarantined`, reason code only. No way back in M2.                                                                                                                                                                                                                      |
|                           | `listForProduct(scope, productId)` / `getById(scope, id)`                   | store        | Merchant-facing; these carry `object_key`, which must never reach a DTO. Every function in this repository is merchant-facing - there is no buyer projection here, see `publicCatalogRepository`.                                                                                     |
|                           | `deleteById(scope, id, actor?)`                                             | store        | `pending` / `quarantined` only; a `verified` asset may have been sold, so it is `INVALID_STATE_TRANSITION`.                                                                                                                                                                           |
| `publicCatalogRepository` | `listPublishedProducts(scope, { limit?, cursor? })`                         | public store | Accepts **only** a `PublicStoreScope`. Hard-codes `status = 'published'`; the projection carries no `id` or `store_id`, and the keyset is `(created_at, slug)` rather than `(created_at, id)` so that `nextCursor` — which IS part of a response body — carries no product id either. |
|                           | `getPublishedProductBySlug(scope, slug)`                                    | public store | `null` for draft, archived and unknown alike, so existence does not leak. Carries `id` - the server-side bridge to the asset projection, exactly like `PublicStoreRow.id`; the DTO mapper MUST strip it.                                                                              |
|                           | `listPublishedForCart(scope, slugs)`                                        | public store | Server-side pricing input; a slug missing from the result is a line the cart must refuse.                                                                                                                                                                                             |
|                           | `listPublishedAssetMetadata(scope, productId)`                              | public store | `{ fileName, sizeBytes, contentType }[]` for a published product's verified assets, oldest version first, via `veilcommerce_published_asset_metadata` (below). The storefront still cannot read `product_assets`. `sizeBytes` is a `bigint`.                                          |
| `auditEventsRepository`   | `record(scope, { action, resourceId?, metadata?, actorId? })`               | store        | `store_id` from the scope. `resource_type` defaults to the segment of `action` before the first dot.                                                                                                                                                                                  |
|                           | `recordForUser(scope, { action, storeId, orgId?, … })`                      | user         | Store lifecycle rows. `actor_id` is forced to the scope's user. Returns `void` - see the restrictive-policy note above.                                                                                                                                                               |
|                           | `listForStore(scope, { limit? })`                                           | store        | Newest first, max 200. Platform (`store_id IS NULL`) rows need the service role.                                                                                                                                                                                                      |

Field validation (lengths, e-mail shape, reserved slugs, theme tokens) is the API's job with the
zod schemas from `@veilcommerce/shared`; the repositories enforce state rules and translate
database outcomes. `pgErrorCode(error)` / `pgConstraintName(error)` are exported for callers that
need to inspect an unmapped driver error.

**Store state rules** (`src/repositories/stores.ts`, re-exported from `src/index.ts` for callers that
need to predict the outcome; `storesRepository.update` is the single enforcement point, and the web
form mirrors these rules in its own copy and field state rather than importing them):

- `canChangeSlug(publishedAt)` - the slug is editable only until the store is **first published**
  (`published_at IS NULL`). Once `published_at` is set it is never cleared, so the slug stays fixed
  even after the store goes back to `draft` or is archived, and a slug that has been public can never
  be freed for another tenant. A later change is `INVALID_STATE_TRANSITION` with
  `details: { field: 'slug', reason: 'published_before', status }`; a slug taken by someone else is
  `CONFLICT` `{ field: 'slug' }`.
- `ALLOWED_STORE_TRANSITIONS` / `canTransitionStore(from, to)` - `draft -> published | archived`,
  `published -> draft | archived`, `archived -> draft` only (an archived store is restored to draft,
  reviewed, then published again; never republished directly). Asking for the current status again is
  a no-op. Anything else is `INVALID_STATE_TRANSITION` with
  `details: { field: 'status', from, to }`.

**Product state rules** (`src/repositories/products.ts`, re-exported from `src/index.ts`) mirror the
store ones deliberately, so a merchant learns one model:

- `canChangeProductSlug(publishedAt)` - editable only until the product is first published, then
  fixed for good, even after it goes back to `draft` or is archived
  (`INVALID_STATE_TRANSITION` `{ field: 'slug', reason: 'published_before', status }`).
- `ALLOWED_PRODUCT_TRANSITIONS` / `canTransitionProduct(from, to)` - `draft -> published | archived`,
  `published -> draft | archived`, `archived -> draft` only. The same status again is a no-op.
- Publishing additionally requires at least one `verified` asset. That is `UNPROCESSABLE` (422) with
  `details: { field: 'status', reason: 'verified_asset_required' }`, not a conflict: the request is
  well formed, the product is simply not ready.
- Currency is immutable and is taken from the store on create. There is **no product delete path**:
  `order_items_product_store_fk` is `ON DELETE restrict` and `product_assets` cascades from
  `products`, so deleting a sold product would orphan `order_items.asset_version`.

Open item (M4 deletion flow): stores survive the soft-deletion of their owner (`users.deleted_at`) -
a published store stays publicly resolvable until that flow decides otherwise.

## Tests

- `src/index.test.ts` – schema-only checks, no database.
- `src/db.integration.test.ts` – creates a throw-away database on `DATABASE_URL`, migrates from
  scratch (twice), seeds twice, exercises the unique/CHECK/composite-FK constraints, verifies that
  the app role is isolated per store and that the service role bypasses RLS, registers an account
  through the repositories under its own user scope (and fails under a foreign one), exercises both
  SECURITY DEFINER lookups from the public scope (revoked / expired / deleted -> null, `last_seen_at`
  touch), the store management rules (member vs admin/owner, slug freeze, `published_at` once,
  public projection without `org_id`), the M2 catalogue (product CRUD and keyset pagination under two
  tenants, the CHECK and slug-conflict mappings, the asset state machine, two **concurrent** version
  allocations both succeeding with distinct versions, the publish guard, `pg_policies` /`pg_proc`
  assertions for every 0006 policy and for both 0006 SECURITY DEFINER functions, the buyer asset
  projection (three columns in version order; nothing for a draft, archived or
  pending/quarantined-only product; zero rows for another tenant's `p_store_id` or an unscoped
  transaction), and the decisive one - a
  `withPublicStoreScope` transaction seeing published products and **zero** `product_assets` rows
  while `withStoreScope` on the same store sees them), `assertRestrictedLogin` for the owner
  connection, and `provisionLoginRoles` with throw-away role names (then connects as those logins to
  prove they are restricted), then drops the database and the roles. Skips with a loud banner if
  Postgres is unreachable; CI must provide the service.

**Run it only against the local compose Postgres.** Since M2 that is enforced, not just documented:
the suite refuses any `DATABASE_URL` whose host is not loopback, and any host matching
`neon.tech` / `vercel` / `supabase.co`, before it opens a connection. It `CREATE DATABASE`s and
`DROP DATABASE … WITH (FORCE)`s, so `DATABASE_URL_NEON`, `DATABASE_URL_NEON_DIRECT` and
`DATABASE_URL_NEON_API` must never be copied into `DATABASE_URL` for a test run.

Drizzle snapshots record no RLS at all (`"policies": {}`, `"isRLSEnabled": false` for every table),
so `drizzle-kit generate` can never notice a dropped or changed policy. The `pg_policies`
assertions in `db.integration.test.ts` are the only regression guard there is: **every new policy
and every new SECURITY DEFINER function needs one.**

## Not in M2

Order and payment writes (M3), entitlements, download tokens and signed URLs (M4), outbox
consumption, malware scanning and an orphan-object sweep for expired `pending` assets (M6), and
encryption of PII columns live in the API/worker packages or later milestones. M2 added product
CRUD, the upload quarantine state machine, the public-catalogue scope and the audit rows M1 deferred;
this package provides the schema, the scoping contract and the repositories those milestones must
use. **M2 performs no malware scanning** - `verified` means the bytes were read back, measured and
signature-checked, nothing more (ADR-0012).
