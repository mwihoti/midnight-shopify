# M2 design: products, private assets, storefront and cart

Status: working design for milestone M2 (plan §8). The storage port and the asset quarantine policy
are recorded in ADR-0012; everything else extends decisions already taken in ADR-0004 (path-based
storefront routing), ADR-0006 (Cloudflare R2 private bucket) and ADR-0010 (API as Vercel functions).
This document is the implementation contract shared by the packages and will be folded into
`docs/M2_REPORT.md` when the gate closes.

M2 acceptance gate (plan §8): **a merchant uploads a PDF and publishes; a public buyer sees the
product but cannot download it without purchase.**

Owner decisions carried into M2:

1. Start M2 now (owner, 2026-12-14 in chat), without waiting for the three M1 open items. None of
   them blocks M2.
2. No paid infrastructure (plan §13). Object storage stays on the Cloudflare R2 free tier that
   ADR-0006 already chose, and M2 MUST be fully buildable, testable and demonstrable **without R2
   credentials**.

Decisions taken by the implementation under a stated assumption (ADR-0012, Proposed):

3. Asset bytes are reached through a **storage port** with three drivers (`memory`, `fs`, `s3`), not
   a direct R2 SDK call. One browser upload flow covers local development, CI and production.
4. M2 ships **byte verification and quarantine**, not malware scanning (§3.4). This is a recorded
   deviation from plan §5's "malware scanning or quarantine", resolved on the quarantine branch.

Items carried over from M1 that M2 touches:

- `audit_events` rows were promised "in M2" by the M1 design and are delivered here (§5.3) for store,
  product and asset lifecycle changes.
- ADR-0011 (built-in accounts) is still **Proposed**. M2 stores merchant files under those accounts,
  which raises the cost of changing identity provider later. The owner has still not answered.
- The live production HTTP checks, the Neon owner password rotation and the shared rate-limit store
  remain open and are not addressed by M2.

Everything below is normative for the M2 implementation. "MUST" is literal.

---

## 1. Scope

In scope: product CRUD with `draft` / `published` / `archived` and exact integer pricing; private
file upload, versioned per product, with server-side byte verification and quarantine; a
published-only public catalogue; a cart with server-computed totals; and the tests that prove the
gate twice (API integration **and** Playwright, because the Playwright job is still
`continue-on-error: true` until M6, so a gate asserted only in the browser is not enforced by CI).

Out of scope, with the milestone that owns each (§10 restates this): checkout and orders (M3);
entitlements, download tokens, signed download URLs and email (M4). **M2 creates no code path that
returns asset bytes or an asset URL to anyone.** Malware scanning (M6); wildcard subdomains (P1,
ADR-0004); product images and rich-text descriptions (not in the MVP plan).

## 2. Storage (`packages/storage`, new, ADR-0012)

### 2.1 The port

A new workspace package `@veilcommerce/storage` exports one interface and three drivers. No other
package may import an S3 client or construct an object URL. `zod` MUST be pinned to exactly `4.6.7`
as in every other package, and the package is consumed as TypeScript source (`exports["."] =
{ types: "./src/index.ts", default: "./src/index.ts" }`) like `@veilcommerce/db`.

```ts
export interface UploadIntent {
  readonly method: 'PUT';
  /** Absolute URL the browser PUTs the bytes to. Single use, expires. */
  readonly url: string;
  /** Headers the browser MUST send verbatim (at least `content-type`). */
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: Date;
  /** Hard byte ceiling the driver itself enforces. */
  readonly maxBytes: number;
}

export interface StoredObjectHead {
  readonly sizeBytes: number;
  readonly contentType: string;
}

export interface StoragePort {
  readonly driver: 'memory' | 'fs' | 's3';
  /** True only for drivers whose bytes survive a process restart. */
  readonly durable: boolean;
  createUploadIntent(input: UploadIntentInput): Promise<UploadIntent>;
  head(key: string): Promise<StoredObjectHead | null>;
  /** Streams stored bytes so `complete` can hash and sniff. Never exposed to a client. */
  read(key: string): Promise<ReadableStream<Uint8Array>>;
  delete(key: string): Promise<void>;
}
```

`StoragePort` MUST NOT expose a public-URL getter. M4's signed download URL is a separate method
added in M4 beside the entitlement check that guards it, so no M2 code can hand out an address.

### 2.2 Drivers

| Driver   | Used by                           | Upload target                                   | Durable |
| -------- | --------------------------------- | ----------------------------------------------- | ------- |
| `memory` | unit tests                        | in-process sink route                           | no      |
| `fs`     | `pnpm dev`, Playwright, CI        | sink route, bytes under `.veilcommerce/assets/` | no      |
| `s3`     | any deployment with R2 configured | R2 presigned `PUT`, direct from the browser     | yes     |

`fs` and `memory` return an intent whose `url` points at the API's own `PUT /v1/uploads/:token` sink
(§7.3). `s3` returns a presigned R2 URL and the bytes never reach the API. The browser code is
identical either way.

`.veilcommerce/` MUST be added to `.gitignore` and `.prettierignore`.

### 2.3 SigV4

The `s3` driver signs with AWS Signature Version 4 (query presigning for `PUT`, header signing for
`GET`/`HEAD`/`DELETE`) using `node:crypto`. No AWS SDK: `@aws-sdk/client-s3` is tens of megabytes
against ADR-0010's 250 MB bundle limit for four operations. The implementation MUST be tested
against the published AWS SigV4 test-suite vectors **and** against MinIO in an integration test
(§2.6).

### 2.4 Driver selection and the production guard

`createStorage(env)` is a plain factory mirroring `createHushhAdapter(opts)`. There is no DI
container and none may be introduced. It picks the driver from `STORAGE_DRIVER`.

Selecting `memory` or `fs` is allowed **only** when `APP_ENV` is `local` or `test`, matching how
`packages/payments-hushh` gates its simulator on `allowSimulation && APP_ENV === 'local'`. Any other
`APP_ENV` MUST throw an error naming the variable and the fix: a deployment that stored merchant
files on a function's ephemeral disk would lose them at the next cold start, silently. The
non-durable drivers carry a human-readable label in the `SIMULATED_HUSHH_LABEL` style, and the
marker module stays import-free so the production path never pulls a dev driver into the bundle.

`STORAGE_DRIVER=s3` with any `R2_*` variable missing throws at startup. When storage is not
configured, the asset routes answer `503 SERVICE_UNAVAILABLE` naming the configuration, the way
`/ready` reports an absent Redis; the rest of the API keeps working.

### 2.5 Logging

`apps/worker/src/logger.ts` already redacts `signedUrl` fields. Object keys, presigned URLs and sink
tokens MUST be added to the redaction lists wherever they could be logged, and THREAT_MODEL T17 is
updated to say so.

### 2.6 Tests

Vitest over the key builder, the filename sanitiser, the signature sniffer, the sink-token HMAC
(including a forged token and an expired one) and the SigV4 vectors. An integration test against
MinIO, skipped when `STORAGE_TEST_S3_ENDPOINT` is unset, covering presign-and-PUT, `head`, `read`,
`delete` and a PUT that exceeds the ceiling.

## 3. Assets

### 3.1 Key layout

```
stores/{storeId}/products/{productId}/assets/{assetId}/v{version}/{safeFileName}
```

Every key is tenant-prefixed (plan §4: "scope queries, storage paths and worker jobs"). `storeId` and
`productId` come from the server-derived scope, never from a request body. `safeFileName` is the
merchant filename reduced to `[A-Za-z0-9._-]`, collapsed, trimmed to 128 characters, falling back to
`asset`. The original filename is kept in `file_name` for display.

`product_assets.object_key` is globally unique, so the scheme MUST be collision-free across tenants:
including `assetId` guarantees that.

### 3.2 Versions

`version` is `max(version) + 1` per product, allocated when the intent is issued and persisted
immediately on a `pending` row. Concurrent intents race on `unique(product_id, version)` and would
surface as a raw 23505, so allocation MUST take a row lock on the product
(`SELECT … FROM products WHERE id = $1 FOR UPDATE`) inside the same transaction.

Versions are monotonic but **not gapless**: an abandoned intent burns a number, because the object
key must be fixed before the bytes are PUT. Once `verified`, a version is immutable; re-uploading
produces a new version, never a mutation.

### 3.3 Lifecycle

```
pending ──complete:pass──> verified
   │
   └──complete:fail──> quarantined
```

- `pending`: an intent was issued and a row exists. No bytes are trusted. Expires; an expired row is
  sweepable and MUST NOT count towards publishing.
- `verified`: bytes exist, size matches, the signature matches the declared content type, and
  `content_hash` is the SHA-256 the server computed by reading them back.
- `quarantined`: verification failed. The object is deleted from storage and the row is kept with a
  machine-readable `quarantine_reason` for the audit trail.

There is no transition out of `quarantined` in M2.

### 3.4 What `complete` verifies, and what it does not

`POST /v1/stores/:id/products/:productId/assets/:assetId/complete` MUST, in order:

1. Load the `pending` row under the store scope; any other state is `409 INVALID_STATE_TRANSITION`.
2. `head()` the object. Absent is `409`; a size over `MAX_ASSET_BYTES` or over the intent's
   `maxBytes` is a quarantine failure.
3. Stream the bytes once, computing SHA-256 and capturing the first 64 bytes. Abort and quarantine if
   the stream exceeds the ceiling, so a liar in `content-length` cannot force an unbounded read.
4. Sniff the signature and require it to match the declared content type (§3.5). A mismatch is a
   quarantine failure: this is what stops a `.exe` renamed to `.pdf`.
5. On success write `content_hash` (lowercase hex), `size_bytes`, `content_type`, `verified_at`,
   state `verified`, and append an audit event.

**This is byte verification, not malware scanning.** A signature-correct PDF carrying a malicious
payload passes. Plan §5 asks for "malware scanning **or** quarantine before delivery"; M2 satisfies
quarantine: assets sit in a private bucket, no M2 code path returns their bytes or a URL, and
publishing requires `verified`. A real scanner is an M6 item, recorded in THREAT_MODEL and in M2's
deviations. **No document may describe M2 as scanning for malware.**

### 3.5 Accepted types and limits

| Declared content type  | Signature required                            |
| ---------------------- | --------------------------------------------- |
| `application/pdf`      | `%PDF-`                                       |
| `application/zip`      | `PK\x03\x04`, `PK\x05\x06` or `PK\x07\x08`    |
| `application/epub+zip` | `PK\x03\x04`                                  |
| `image/png`            | `\x89PNG\r\n\x1a\n`                           |
| `image/jpeg`           | `\xff\xd8\xff`                                |
| `audio/mpeg`           | `ID3` or `\xff\xfb` / `\xff\xf3` / `\xff\xf2` |
| `video/mp4`            | `ftyp` at offset 4                            |
| `text/plain`           | no signature; bytes MUST decode as UTF-8      |
| `text/markdown`        | no signature; bytes MUST decode as UTF-8      |

`MAX_ASSET_BYTES` is 50 MiB for `s3`. Through the sink the effective limit is 1 MiB, because three
separate caps sit between a browser and the API: Next's server-action body limit, ADR-0010's bridge
refusal above `MAX_BODY_BYTES`, and Fastify's own `bodyLimit` (`apps/api/src/server.ts`). Both
numbers are configuration (`MAX_ASSET_BYTES`, `MAX_SINK_UPLOAD_BYTES`) and both are reported in the
intent so the browser refuses early. The e2e fixture PDF is a few kilobytes and fits either way.

Per product: at most 10 assets in a non-`quarantined` state.

## 4. Environment (`packages/config`)

A storage group is added to `serverEnvSchema` **and** `apiEnvSchema`. Two test invariants bind this
and MUST be honoured, not worked around:

- every key in `apiEnvSchema` must exist in `serverEnvSchema` with an **identical** parser
  (`env.test.ts` asserts `ServerEnv extends ApiEnv` and compares every shared key's parsed value);
- `API_SERVER_ONLY_KEYS` must equal exactly `SERVER_ONLY_KEYS ∩ keys(apiEnvSchema.shape)`.

| Variable                | Schema                                          | Notes                                               |
| ----------------------- | ----------------------------------------------- | --------------------------------------------------- |
| `STORAGE_DRIVER`        | `z.enum(['memory','fs','s3']).default('fs')`    | non-durable drivers need `APP_ENV` `local`/`test`   |
| `STORAGE_FS_ROOT`       | optional string, default `.veilcommerce/assets` | `fs` only                                           |
| `STORAGE_SINK_SECRET`   | optional string, min 32 chars                   | HMAC key for sink tokens; required by `fs`/`memory` |
| `MAX_ASSET_BYTES`       | int, 1..`52428800`, default `52428800`          |                                                     |
| `MAX_SINK_UPLOAD_BYTES` | int, 1..`1048576`, default `1048576`            | ADR-0010 bridge limit                               |
| `R2_ENDPOINT`           | existing `httpUrl`, becomes optional            | required when `STORAGE_DRIVER=s3`                   |
| `R2_BUCKET`             | existing, becomes optional                      | required when `STORAGE_DRIVER=s3`                   |
| `R2_ACCESS_KEY_ID`      | existing, becomes optional                      | required when `STORAGE_DRIVER=s3`                   |
| `R2_SECRET_ACCESS_KEY`  | existing, becomes optional                      | required when `STORAGE_DRIVER=s3`                   |
| `R2_REGION`             | string, default `auto`                          | R2 expects `auto`                                   |

Use the `optionalString.pipe(x.optional())` idiom so an empty string means unset; a plain
`.optional()` on a URL makes `''` an error. The conditional requirement when `s3` is selected is a
`superRefine` on the schema, not a runtime check buried in the driver.

`STORAGE_SINK_SECRET` joins `SERVER_ONLY_KEYS` **and** `API_SERVER_ONLY_KEYS`. Every variable gets a
commented block in the repo-root `.env.example` in the established banner style with
`PLACEHOLDER_…` values only, and MUST be added to `turbo.json` (`globalEnv` / `globalPassThroughEnv`)
because turbo runs in strict env mode and would otherwise hide them from tasks.

`.env.example` stays at the **repo root**. `apps/api/src/test-env.ts` reads it by relative path,
`turbo.json` lists it as a build input, and three CI jobs `cp .env.example .env`.

## 5. Database (`packages/db`), migration `0006_catalog_assets_public_scope`

Never edit migrations 0000-0005. Generate the pair with
`drizzle-kit generate --name catalog_assets_public_scope` (the schema-diff recipe) and hand-append
the RLS section to the generated `.sql`, which is what 0004 and 0005 did. Do **not** use
`--custom`: it writes `meta/0006_snapshot.json` as a byte copy of 0005, so the next
`drizzle-kit generate` emits a second migration for the same columns. Verify with
`drizzle-kit check` ("Everything's fine") and a dry `generate` into a throw-away `--out`
("No schema changes"). Never hand-edit `drizzle/meta/_journal.json` or a snapshot.
Drizzle snapshots do not record RLS, so
`drizzle-kit generate` will never notice a policy change: every new policy MUST get a `pg_policies`
assertion in `db.integration.test.ts` or it is unprotected against regression.

### 5.1 Schema changes

`products` gains nothing. `product_assets` gains:

| Column              | Type                                            | Notes                                   |
| ------------------- | ----------------------------------------------- | --------------------------------------- |
| `state`             | `asset_state` enum, not null, default `pending` | `pending` / `verified` / `quarantined`  |
| `quarantine_reason` | text, null                                      | reason code only, never raw bytes       |
| `intent_expires_at` | timestamptz, null                               | set on `pending`, cleared on `verified` |
| `verified_at`       | timestamptz, null                               |                                         |
| `updated_at`        | timestamptz, not null                           | the table only had `created_at`         |

`asset_state` is a **new** enum, so it may be referenced by a CHECK in the same migration. (Adding a
value to an existing enum and using it in the same file fails with 55P04, as migration 0004 had to
work around; that trap does not apply here but MUST NOT be reintroduced for `product_status`.)

`content_hash` and `size_bytes` are NOT NULL today but are unknown while `pending`. The migration
makes both nullable and adds a CHECK that they are non-null whenever `state = 'verified'`. The
existing `content_hash ~ '^[0-9a-f]{64}$'` check MUST be preserved for non-null values.

Index `product_assets_product_state_idx on (product_id, state)` supports the publish check.

### 5.2 The public catalogue scope

`withPublicScope` sets no `app.current_store_id`, so RLS shows it **zero** products: a public
catalogue written against it silently returns `[]` rather than failing loudly. The storefront must
therefore resolve the slug under `withPublicScope` and then open a store scope for the catalogue.

But a plain `withStoreScope` cannot tell a merchant from an anonymous buyer: `products_tenant_isolation`
and `product_assets_tenant_isolation` are `FOR ALL` on `store_id` with no status predicate, so that
transaction has full read on every product **and every `product_assets.object_key`** for the tenant.
Today the only protection would be the repository's own filter. That is not enough for the gate.

The fix is a third scope plus a restrictive policy:

```ts
export const SCOPE_KIND_SETTING = 'app.scope_kind' as const;
export async function withPublicStoreScope<T>(
  handle: DbHandle,
  storeId: string,
  fn: (scope: PublicStoreScope) => Promise<T>,
): Promise<T>;
```

It sets `app.current_store_id` **and** `app.scope_kind = 'public_catalog'`, and yields a
`PublicStoreScope` carrying `readonly publicCatalog: true`. That marker alone does **not** make the
two scopes mutually unassignable: `PublicStoreScope` structurally satisfies `StoreScope` (both have
`tx` and `storeId`), so `StoreScope` MUST also carry `readonly publicCatalog?: never`. Both
directions are pinned with `@ts-expect-error` assertions in `index.test.ts`.

`withStoreScope` **and** `withUserScope` MUST set `app.scope_kind = 'tenant'` explicitly.
`veilcommerce_scope_kind()` is NULL when unset and `NULL <> 'public_catalog'` evaluates to NULL, so
the restrictive policies below fail closed: without it, a user-scope transaction cannot write the
audit row that §5.3 requires. `withPublicScope` deliberately leaves it NULL, because it can see none
of the restricted tables anyway.

Migration 0006 adds `veilcommerce_scope_kind()` following the house SECURITY DEFINER idiom already
used by `veilcommerce_current_user_org_ids` — `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE` to the app
role, `SET search_path = public, pg_temp` — and a **RESTRICTIVE** policy:

```sql
CREATE POLICY product_assets_not_public_catalog ON product_assets
  AS RESTRICTIVE FOR ALL TO veilcommerce_app
  USING (veilcommerce_scope_kind() <> 'public_catalog')
  WITH CHECK (veilcommerce_scope_kind() <> 'public_catalog');
```

A restrictive policy ANDs with the permissive tenant policy, so the storefront physically cannot read
an object key even if a future route asks for one. The same policy is applied to **every**
`TENANT_TABLES` entry except `stores` and `products`: `product_assets`, `orders`, `order_items`,
`payment_accounts`, `payment_attempts`, `entitlements`, `download_tokens`, `webhook_events`,
`privacy_credentials`, `outbox_jobs` and `audit_events` — eleven tables, so M3 and M4 inherit it
rather than having to remember it. `audit_events` is load-bearing rather than speculative: this
migration starts writing store and product lifecycle rows into it, and its tenant policy is keyed on
the current store, so without the restrictive policy an anonymous storefront transaction could read
the merchant's whole audit trail. `products` is excluded because the storefront must read it;
`stores` because a published store row is public data by definition.

0006 also adds a permissive `audit_events_org_member_insert` (`FOR INSERT`, requiring
`actor_id = veilcommerce_current_user_id()` and the store to be in one of the caller's
organisations). §5.3 moves store lifecycle events onto `auditEventsRepository`, but those writes
happen under a user scope where `veilcommerce_current_store_id()` is NULL, so the tenant policy
refuses the INSERT with 42501. Without this policy the requirement is unmeetable without a
service-role call site inside a request handler, which is worse.

### 5.2.1 Public asset metadata

§6 wants `PublicProductDto.assets` to carry `{ fileName, sizeBytes, contentType }` while §5.2 makes
`product_assets` unreadable from a public-catalogue transaction. Both cannot hold directly, and the
resolution MUST NOT be to open a tenant `withStoreScope` inside a public request handler — that
re-opens the exact hole the restrictive policy exists to close, guarded only by developer discipline.

Instead 0006 adds a fourth SECURITY DEFINER function to the same house idiom:

```sql
CREATE OR REPLACE FUNCTION veilcommerce_published_asset_metadata(p_store_id uuid, p_product_id uuid)
  RETURNS TABLE (file_name text, size_bytes bigint, content_type text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
    SELECT a.file_name, a.size_bytes, a.content_type
    FROM product_assets a
    JOIN products p ON p.id = a.product_id AND p.store_id = a.store_id
    WHERE a.store_id = p_store_id
      -- Without this line the function is a cross-tenant read primitive. SECURITY DEFINER runs as
      -- the table owner and so bypasses RLS: a transaction scoped to store A could pass store B's
      -- id and get B's catalogue back, and anyone holding EXECUTE could enumerate every tenant.
      -- The caller's argument is only ever a narrowing filter, never the authority.
      AND a.store_id = veilcommerce_current_store_id()
      AND a.product_id = p_product_id
      AND a.state = 'verified'
      AND p.status = 'published'
    ORDER BY a.version
  $fn$;
```

It returns exactly three columns and never `object_key`, and it re-checks both `verified` and
`published` in SQL, so a caller cannot widen it. `publicCatalogRepository` exposes it as
`listPublishedAssetMetadata(scope: PublicStoreScope, productId)`, which means no public handler ever
holds a tenant scope. A tenant-scoped equivalent stays available for the merchant dashboard, which
legitimately sees everything.

Adding the third and fourth SECURITY DEFINER functions is an explicit review item in
`packages/db/README.md` and both MUST be listed under its "Reviewed identity call sites".

### 5.3 Repositories

`productsRepository` grows to the full shape, modelled exactly on `storesRepository` (private
`selectFor…` builder, module-level projection objects, reads returning `rows[0] ?? null` so a hidden
row is `null` and never an error, writes re-read through the projection before returning):

- `list(scope, { status?, limit, cursor })` — keyset pagination on `(created_at, id)`.
- `getById(scope, id)`, `getBySlug(scope, slug)`.
- `create(scope, input)` — currency is taken from the scoped **store**, not the caller.
- `update(scope, id, patch)` — slug editable only while `published_at IS NULL`, mirroring
  `canChangeSlug`; later changes are `INVALID_STATE_TRANSITION`. Currency is immutable.
- `transition(scope, id, status)` — the guard table below; publishing stamps `published_at` once and
  never clears it.
- `countVerifiedAssets(scope, productId)` — the publish precondition.

| From        | `draft`                | `published`                    | `archived` |
| ----------- | ---------------------- | ------------------------------ | ---------- |
| `draft`     | –                      | yes, needs ≥1 `verified` asset | yes        |
| `published` | yes                    | –                              | yes        |
| `archived`  | yes (restore as draft) | no                             | –          |

There is **no product delete path**: `order_items_product_store_fk` is `ON DELETE restrict`, and
`product_assets` cascades from `products`, which would orphan `order_items.asset_version`. Archive
only.

Two error-mapping defects in the current stub MUST be fixed as part of this work, because M2 routes
would otherwise return 500s:

- `productsRepository.create` does not call `translatePgError` at all, so a duplicate
  `(store_id, slug)` is a 500 today. Wrap every write with
  `translatePgError(error, { unique: { products_store_id_slug_unique: 'slug' }, rlsAsForbidden: true })`.
- `pg-errors.ts` maps only 23505 and 42501. The price, hash and size CHECK constraints surface as
  raw driver errors. Add a `check?: Record<string, string>` branch (the driver field is
  `constraint_name`, unwrapped from `DrizzleQueryError.cause`) and map the catalogue checks, while
  still validating in zod at the API edge so a check violation is a bug, not a user path.

`productAssetsRepository`: `listForProduct`, `getById`, `createPending`, `markVerified`,
`markQuarantined`, `nextVersion` (row-locked, §3.2), `deleteById` (only `pending` or `quarantined`).

`publicCatalogRepository` takes a `PublicStoreScope` only and hard-codes `status = 'published'` in
every query: `listPublishedProducts`, `getPublishedProductBySlug`, `listPublishedForCart`.

`auditEventsRepository.record(scope, { action, resourceId, metadata })` is added and called on
product create / update / transition and asset verify / quarantine. Store lifecycle events are moved
onto it in the same change, closing M1 open item 5.

Keep all errors in the existing `ERROR_CODES` vocabulary; invent no new codes.

### 5.4 Tests

`db.integration.test.ts` gains: product CRUD under two tenants, a cross-tenant read returning zero
rows, the publish guard, version allocation under concurrency, `pg_policies` assertions for every new
policy, and the decisive one — `withPublicStoreScope` sees published products and **zero**
`product_assets` rows while `withStoreScope` on the same store sees them.

Several hard-coded counts break on any addition and MUST be updated together: `expect(result.applied)`
(twice), `expect(TABLE_NAMES).toHaveLength(18)` in `index.test.ts`, the information_schema and
`pg_class` equality assertions, and the seed summary. Use the existing `withRollback` + nested
savepoint pattern for constraint probes.

`db.integration.test.ts` CREATE/DROPs databases on whatever `DATABASE_URL` resolves to and — unlike
`v1.integration.test.ts` — has **no hosted-URL guard**. M2 MUST add one, refusing any host that is
not loopback. `DATABASE_URL_NEON*` must never be used by tests.

## 6. Shared schemas (`packages/shared`)

New `src/schemas/products.ts`, exported from `src/index.ts`, in the style of `schemas/stores.ts`:

- `PRODUCT_STATUSES` / `productStatusSchema`, mirroring `packages/db/src/schema/enums.ts` exactly,
  with the "keep the two lists identical" comment and a test asserting the array, as
  `STORE_STATUSES` has.
- Reuse the existing slug validator rather than defining a new one; product slugs are unique per
  store, not globally. Note it has a 3-character minimum, so `slugify()` output may be invalid and
  the create form must handle that rather than assume.
- `productTitleSchema` (1..140), `productDescriptionSchema` (0..5000).
- Price on the wire is a string of minor units validated by the existing `minorUnitsSchema`.
  Floating point MUST be rejected, never rounded. A decimal typed by a merchant goes through
  `decimalToMinor(value, currencyExponent(currency))` in the web layer, because `parseMinorUnits`
  rejects `'5.00'`.
- `createProductBodySchema`, `updateProductBodySchema` (partial, at least one field,
  `UPDATE_PRODUCT_FIELDS`).
- `assetUploadIntentBodySchema` (`fileName`, `contentType` from the allowlist, `sizeBytes`).
- `cartCookieSchema`, `cartQuoteBodySchema` (§7.4). Any nested object uses `z.strictObject` so
  unknown keys are rejected, not stripped.
- DTOs: `ProductDto`, `ProductListDto`, `ProductAssetDto`, `PublicProductDto`,
  `PublicProductSummaryDto`, `CartQuoteDto`.

`priceMinor` is a `bigint` end to end and `JSON.stringify` throws on it: every DTO carries it as a
string via `.toString()` in the mapper with `z.string()` in the response schema. An unconverted
bigint fails the zod response serializer, which becomes an opaque `500 INTERNAL`.

`PublicProductDto` MUST NOT carry `id`, `storeId`, `objectKey`, `contentHash` or any asset id. Its
`assets` array carries `{ fileName, sizeBytes, contentType }` only, read through the SECURITY
DEFINER projection of §5.2.1 and never by selecting `product_assets` from a public transaction.
`sizeBytes` is a `bigint` column, so like `priceMinor` it crosses the wire as a string.

Descriptions are **plain text**: stored as submitted, rendered as text, never as HTML and never
through `dangerouslySetInnerHTML`. Plan §9's "sanitise merchant-authored content" is met by having no
markup path at all. Titles, descriptions and filenames are the first untrusted merchant content on a
public page (T14) and CSP is still report-only, so there is no backstop — this rule is load-bearing.

## 7. API contract (`apps/api`, `/v1`)

New modules `routes/v1/products.ts` and `routes/v1/assets.ts`, registered in `routes/v1/index.ts`
before `webhookRoutes` (which strips content-type parsers in its own scope). Route modules are plain
async plugins without `fastify-plugin`, so anything decorated inside one is invisible outside: the
storage port is attached to the root instance the way `registerSession` and `registerCsrfGuard` are.

### 7.1 Merchant routes

| Method | Path                                                       | Notes                                  |
| ------ | ---------------------------------------------------------- | -------------------------------------- |
| GET    | `/stores/:id/products`                                     | `?status&limit&cursor`                 |
| POST   | `/stores/:id/products`                                     | 201; currency from the store           |
| GET    | `/stores/:id/products/:productId`                          | 404 when not visible                   |
| PATCH  | `/stores/:id/products/:productId`                          | fields, slug (never published), status |
| GET    | `/stores/:id/products/:productId/assets`                   |                                        |
| POST   | `/stores/:id/products/:productId/assets/upload-intent`     | 201 `{ asset, intent }`                |
| POST   | `/stores/:id/products/:productId/assets/:assetId/complete` | 200 `ProductAssetDto`                  |
| DELETE | `/stores/:id/products/:productId/assets/:assetId`          | 204; `pending`/`quarantined` only      |

Authentication is **not** enforced by a hook: `request.user` is merely populated, so a handler that
forgets `requireUser(request)` is silently public. Every protected handler starts with
`const { id: userId } = requireUser(request);`.

A store id in the path is never authority. It MUST be re-resolved through
`withUserScope(app.db, userId, s => storesRepository.getForUser(s, id))`, and only the returned
`store.id` may be passed to `withStoreScope`. A store the caller cannot see is `404`, byte-identical
to a missing one, so membership is not probeable. `403 FORBIDDEN` with
`details: { reason: 'manager_role_required', role }` is only for a caller who can see the row but
lacks the role.

Pagination convention, first made real here: `?cursor=&limit=` with a maximum of 100 and a response
of `{ items, nextCursor }`.

`routes.md` promises `403 TENANT_SCOPE_VIOLATION` for store-scope mismatches "M2+" and nothing uses
it. M2 MUST either use it deliberately — the natural case is a product id that resolves under a
different store than the path's — or correct `routes.md`. Do not leave the contract dangling.

### 7.2 Public routes

| Method | Path                                         | Notes                                  |
| ------ | -------------------------------------------- | -------------------------------------- |
| GET    | `/public/stores/:slug`                       | extended with a first page of products |
| GET    | `/public/stores/:slug/products`              | `?limit&cursor`                        |
| GET    | `/public/stores/:slug/products/:productSlug` | 404 for draft and archived             |
| POST   | `/public/stores/:slug/cart/quote`            | server-computed totals                 |

Each resolves the slug under `withPublicScope` via `storesRepository.findPublishedBySlug`, then opens
`withPublicStoreScope` (§5.2). `PublicStoreRow` **does** include `id` — that is the intended bridge —
but it MUST be stripped from every response body; an existing integration test asserts the published
store body does not contain the store id. Unknown, draft and archived stores and products all return
the same `404` body.

### 7.3 Upload sink (`fs` / `memory` drivers only)

`PUT /v1/uploads/:token` accepts the raw body once and writes it through the port. The token is an
HMAC-SHA256 over `{ key, maxBytes, contentType, expiresAt, nonce }` keyed by `STORAGE_SINK_SECRET`,
compared in constant time. The route MUST:

- be registered only when the active driver is `fs` or `memory`, and refuse when `APP_ENV` is neither
  `local` nor `test`;
- live in its own encapsulated plugin scope with its own content-type parser, the way `useRawBody`
  does for `/v1/webhooks`; `@fastify/multipart` is not a dependency and must not become one;
- be exempt from the session requirement (the token is the credential) and listed **explicitly** in
  the CSRF exemption, never matched by a pattern, because it is cookie-less;
- enforce `content-length` and the streamed length against `maxBytes`, and reject on either;
- refuse a second PUT for the same nonce;
- still be rate limited.

This is a development affordance, documented as such in `apps/api/routes.md`, `apps/api/README.md`
and ADR-0012.

### 7.4 Cart

The cart is **not** server state. The browser holds a cookie `vc_cart`, `SameSite=Lax`, `Path=/`, not
`HttpOnly`, max 4 KB, holding `{ v: 1, storeSlug, lines: [{ productSlug, quantity }] }` validated by
`cartCookieSchema`. It is never trusted: `POST /public/stores/:slug/cart/quote` re-reads every
product, refuses anything not `published`, refuses a currency differing from the store currency, and
computes the total with `computeCartTotal` from `@veilcommerce/commerce`, which already exists and
MUST NOT be reimplemented. The response carries frozen titles and unit prices for display.

`computeCartTotal` rejects duplicate product lines, so the **UI** merges quantities, not the
function. Its `MAX_CART_LINES` (100) and `MAX_LINE_QUANTITY` (10 000) are the bounds the endpoint
schema MUST use; picking different ones would make validation and totals disagree.

A cart holds one store (plan §4). A quote whose slug differs from the cookie's `storeSlug` is `400
VALIDATION_FAILED`. Note that a cross-store line raises `TENANT_SCOPE_VIOLATION` (403) inside
`computeCartTotal` while an invisible store or product must be `404` at the route layer; mixing the
two leaks existence.

### 7.5 Errors, CSRF, rate limits

No new error codes. Unknown or invisible resource `404 NOT_FOUND`; slug collision `409 CONFLICT`; a
forbidden lifecycle move or a slug change after publication `409 INVALID_STATE_TRANSITION`;
publishing without a `verified` asset `422 UNPROCESSABLE`; a type or size failure at `complete`
`422 UNPROCESSABLE` with the quarantine reason in `details`; storage unconfigured `503`.

The CSRF guard is global and already covers every new mutating route, so integration tests MUST send
`headers.origin = APP_BASE_URL` (the `call()` helper does unless `withOrigin: false`) and any curl
example in the docs needs `-H 'Origin: <APP_BASE_URL>'`.

Per-route rate limits go in `config: { rateLimit: … }`, **not** in `schema`, where they silently do
nothing. Upload-intent issuance gets 30/min/IP because each intent allocates a version number.

### 7.6 DTOs

Add `productDtoSchema`, `publicProductDtoSchema`, `productListSchema`, `productAssetDtoSchema` to
`lib/dto.ts` with `satisfies z.ZodType<…>`, plus the `to…Dto` mappers, following the existing
`isoDate` and `.toISOString()` patterns. `product_assets.object_key` must never appear in any DTO;
never declaring it in the response schema is the enforcement point.

### 7.7 Tests

`v1.integration.test.ts` (or a new sibling) reuses the `call()` / `register()` / `Actor` harness to
prove: the full merchant lifecycle; a second merchant getting 404 on the first's product; the publish
guard; a `complete` with mismatched magic bytes landing in `quarantined` with the object deleted; the
public routes hiding drafts; a cart quote refusing an unpublished line; and no `object_key` anywhere
in any public body. `server.test.ts` gains the new mutating routes in its 401-without-session table.

## 8. Web app (`apps/web`)

Imports inside `apps/web` use `@/lib/...` with **no** `.js` suffix (Bundler resolution); imports
inside `packages/*` MUST carry `.js` (NodeNext). Mixing them breaks `pnpm typecheck` or the Turbopack
build, which uses `tsconfig.turbopack.json`.

`apps/web`'s vitest runs with `environment: 'node'` and excludes `e2e/**`, so there is no DOM: keep
M2 logic in pure `lib/**` modules, as `lib/stores/*` already is. Component tests belong in
`packages/ui` (jsdom).

### 8.1 Merchant pages

- `/dashboard/[storeId]/products` — list with status pills, an exported empty-state component (not
  inline JSX, following `StoreListEmpty`), and "New product".
- `/dashboard/[storeId]/products/new`.
- `/dashboard/[storeId]/products/[productId]` — edit, publish / unpublish / archive / restore reusing
  the `store-status-actions` pattern, and the asset panel.

Conventions that MUST be followed:

- Next 16 passes `params` and `searchParams` as Promises: `const { storeId } = await params`.
- Validate `[storeId]` with `parseStoreIdParam` before any API call, then `notFound()`.
- `apiCall`'s `path` is the API-root path (`/v1/products`), never `/api/...`. It never throws on
  status: the house pattern is `404 → notFound()`, `401 → redirect(loginPath(...))`, anything else
  `→ throw new Error(...)` with code, status and requestId.
- **No `revalidatePath`.** Freshness comes from every page being dynamic, with outcomes carried in
  redirect query flags (`?created=1`, `?saved=1`, `?error=<code>`). Adding caching breaks that model
  silently.
- `applySetCookies` works only in server actions and route handlers; product actions must not call
  it during rendering.
- A `'use server'` module may export only async functions; message constants stay module-private.
- `redirect()` throws: no `return` after it, and never inside a try/catch that swallows it.
- Field errors key on the **form** field name, not the API token, exactly as `updateAction` rewrites
  `themeJson` → `accentColor`. Set the form-level `message` only when there are no field errors.
- `htmlFor` must be unique per page; the convention is `store-<field>`, so use `product-<field>`.
- A product status pill follows the `components/store-status-pill.tsx` + `lib/stores/status.ts`
  Badge-variant precedent; `StatusPill` from `packages/ui` covers order/payment/credential/refund
  only and will not type-check for product status.
- Prices use `packages/shared/src/money.ts`. The store currency may be outside
  `STORE_CURRENCIES` (that list is only the form's short list), and `currencyLabel` already falls
  back to the bare code.

### 8.2 Upload flow in the browser

`formString(formData, name)` returns `''` for a `File` and cannot read an upload, so the upload is a
client component, not a server action: pick file → `POST …/upload-intent` through the same-origin
`/api` path via `apiUrl()` from `lib/api/client.ts` (staying same-origin so the CSRF guard is
satisfied) → `PUT` the bytes to `intent.url` with `intent.headers` → `POST …/complete` → refresh. It
MUST check `file.size` against `intent.maxBytes` before the PUT and show the server's quarantine
reason on failure.

CSP (`lib/security-headers.ts`) is report-only and `connect-src` is `'self'`. It MUST be widened to
include the R2 endpoint origin when `STORAGE_DRIVER=s3` — the origin from `R2_ENDPOINT`, never a
wildcard — with a unit test in the existing `lib/security-headers.test.ts`, so that enforcing CSP in
M6 does not break uploads.

### 8.3 Storefront

- `/s/[slug]` — published products in a responsive grid, prices through `lib/pricing.ts`, each
  linking to its product page. Replaces the M1 placeholder body.
- `/s/[slug]/products/[productSlug]` — title, plain-text description, price, the asset list as
  name/size/type text, "Add to cart", and **no download affordance of any kind**. `notFound()` for
  draft, archived and unknown.
- `/s/[slug]/cart` — lines from the cookie, totals from the quote endpoint, quantity edit and remove,
  and a "Checkout" button linking to the M3 placeholder, visibly labelled as not yet available.

"Add to cart", "update quantity" and "remove" are **server actions** that rewrite the `vc_cart`
cookie and redirect, because a cookie cannot be set during rendering.

Responsive: the Tailwind breakpoints the dashboard already uses, single column under `sm`. There is
no `tailwind.config` file; a new `packages/ui` component must be exported from
`packages/ui/src/index.ts` with a `.js`-suffixed path, and its classes are generated only because
`app/globals.css` has `@source '../../../packages/ui/src'`.

### 8.4 Tests

Vitest for the cart cookie codec, the upload client's size guard and the product form mapping.
Playwright `e2e/m2-catalogue.spec.ts` proves the gate: register, create a store, create a product,
upload a small PDF, publish, then in a **fresh context with no session** open `/s/<slug>`, see the
product, open its page, assert no link, button or URL in the DOM resolves to the asset, add to cart,
see a correct total. A second spec asserts a second merchant cannot reach the first's product by any
route.

Playwright finds inputs with `getByLabel('<FormField label>')`, so label strings are part of the
contract, and button matching needs `exact: true` where one label is a substring of another
(`Publish` vs `Unpublish`). Two existing assertions break when M2 lands and MUST be updated:
`e2e/m1-tenancy.spec.ts` asserts the literal badge `Catalogue arrives in M2`, and `e2e/smoke.spec.ts`
asserts `M1 in progress`.

`apps/web/lib/milestones.ts` moves M1 to `done` and M2 to `in-progress`, with
`milestones.test.ts`, the landing badge copy and `lib/site.ts` updated to match.

## 9. Docs and operations

- `docs/ADRs/0012-object-storage-port-and-asset-quarantine.md` (Proposed), registered in **both**
  `docs/README.md` tables and the root `README.md` documentation list.
- `docs/THREAT_MODEL.md`: append to the Status changelog; fix the boundary line for the R2 bucket and
  add a boundary rule for merchant-uploaded bytes; rewrite T5, T13 and T14 mitigations prefixed
  `**M2 (implemented):**`; touch T1 (storage prefixes, ownership re-check) and T17 (object keys,
  presigned URLs and sink tokens in the redaction list); add new rows starting at **T35**; resolve the
  open item "Choose the malware scanning/quarantine mechanism for uploads (M2)" honestly as
  quarantine-only. T-numbers are never reused or renumbered; severities are only H / M / L.
- `docs/RUNBOOK.md`: §6 the new variables and the `turbo.json` additions; §7 the R2 credential entry;
  §8 the object-storage backup checkbox; §10.1 the M2 post-deploy walk-through; a new §12 for the
  bucket, its least-privilege token (object read/write on one bucket, no bucket administration, no
  public access), the `STORAGE_DRIVER` matrix, the local MinIO option and how to verify a bucket is
  not public.
- `apps/api/routes.md` (flip the four M2 rows, add the detail table, the quarantine and version
  rules, and the pagination convention), `apps/api/README.md`, `apps/web/README.md`,
  `packages/db/README.md` (repositories table, the stale "Not in M1" section, the new SECURITY
  DEFINER call site), `packages/storage/README.md`, `.env.example`, `turbo.json`, `docs/README.md`,
  root `README.md`.
- `packages/db/src/repositories/products.ts` header says "Product CRUD flows … are M1". That is
  stale; correct it rather than copy it.
- `infra/docker-compose.yml`: an optional `minio` service on `127.0.0.1` with dev-only credentials, so
  plan §10's "R2-compatible private assets" integration test can run locally.
- `.github/workflows/ci.yml` needs no edit for a new `packages/*` package (the checks job builds
  `--filter='./packages/*'`), but the header comment should gain the M2 e2e spec name, and any new
  shell variable needs the job `env:` block as well as `turbo.json`.
- `docs/BUILD_MVP_PLAN.md` is in `.prettierignore` and must stay byte-identical. Never edit the plan
  to accommodate an M2 decision; supersede it in the ADR.

## 10. Out of scope for M2 (explicitly)

Checkout and orders (M3). Entitlements, download tokens, signed URLs, email (M4). Midnight anything
(M5). Malware scanning, a shared rate-limit store, object-storage backup and an orphan-object sweep
(M6). Wildcard subdomains (P1). Product images, variants, discounts, tax, inventory, rich-text
descriptions, search and bulk import: not in the MVP plan at all.

## 11. Deviations recorded during implementation

Where the code departs from the sections above, the code is right and the wording above is adjusted
in place; the departures are also listed here, and `docs/M2_REPORT.md` §2 points at this section.

### Wave A (packages)

1. **Migration recipe.** 0006 was generated from the schema diff with `--name`, not `--custom`,
   because `--custom` copies the previous snapshot and would make the next `generate` emit a
   duplicate migration. §5 was corrected in place.
2. **Eleven restrictive policies, not seven.** §5.2 was corrected in place; `audit_events` is the
   load-bearing addition.
3. **`audit_events_org_member_insert`** was added so §5.3's audit requirement is reachable from a
   user scope without a service-role call in a request handler. Recorded in §5.2.
4. **`withUserScope` also sets `app.scope_kind = 'tenant'`**, because the restrictive policies fail
   closed on NULL. Recorded in §5.2.
5. **`StoreScope` carries `readonly publicCatalog?: never`.** §5.2's original claim that the positive
   marker alone prevented assignment was structurally false. Corrected in place.
6. **Keyset cursors carry microsecond precision** via `to_char(... 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.
   Drizzle maps `timestamptz` to a millisecond `Date`, which rounded down, re-included the boundary
   row and never advanced when a page shared one millisecond. Found by a failing test.
7. **`productsRepository.list` returns `{ items, nextCursor }`**, a breaking change to the M0 stub
   signature, required by §5.3's pagination.
8. **`NewProductInput` has no `status` and no `currency`.** Currency comes from the scoped store;
   status is omitted so publishing can only go through `transition`, where the verified-asset
   precondition lives.
9. **Two tightenings beyond §5.1's column table:** a CHECK that `quarantine_reason` is present only on
   a quarantined row, and `MAX_ASSETS_PER_PRODUCT = 10` enforced in `createPending` (§3.5 stated the
   limit but gave it no home).
10. **A backfill in 0006** marks pre-existing assets `verified`, since under the old model a row with
    a non-null hash and size was a completed upload. Without it the seeded published product would
    have had zero verified assets and contradicted its own publish rule.
11. **`auditEventsRepository.recordForUser` returns `void`.** `INSERT ... RETURNING` would need a
    SELECT policy that no caller wants.
12. **`packages/db`'s integration suite now refuses a non-loopback `DATABASE_URL`**, closing a gap the
    api suite already covered. It creates and drops databases.
13. **`createStorage(options)`, not `createStorage(env)`.** `@veilcommerce/storage` does not import
    `@veilcommerce/config`; `apps/api` maps env to options. §2.4's wording stands as intent.
14. **`NonDurableStoragePort extends StoragePort` with `acceptSinkUpload`.** The sink must write
    bytes, but adding a write method to `StoragePort` would weaken §2.1's "no byte path" property, so
    only the two non-durable drivers have it and a contract test pins the base interface to six
    members.
15. **The non-durable marker is `{ durable: false, nonDurableLabel }`**, not a `simulation` flag:
    these drivers really store bytes, they just are not durable, which `StoragePort.durable` already
    expresses.
16. **`APP_ENV` has no `test` member** (`local` / `sandbox` / `production`), so §2.4's
    "`local` or `test`" is implemented as `APP_ENV === 'local' || NODE_ENV === 'test'`.
17. **The non-durable refusal is a standalone guard** (`assertDurableStorage`,
    `nonDurableStorageViolations`), mirroring `assertNoProductionMoney`, not a schema refinement.
    `STORAGE_DRIVER` defaults to `fs`, so refusing at load time would stop a sandbox deployment from
    booting rather than letting §2.4's 503 behaviour apply.
18. **MinIO sits behind a compose `profiles: ['storage']`**, matching the existing `--profile
midnight` mechanism, because §9 and ADR-0012 both call it optional.
19. **`createProductBodySchema` has no `currency` field** at all, rather than accepting and ignoring
    one.
20. **`MAX_CART_LINES` / `MAX_LINE_QUANTITY` are re-declared in `packages/shared`** rather than
    imported from `@veilcommerce/commerce`, which would be a dependency cycle. A test reads
    `packages/commerce/src/cart.ts` and asserts the literals still match.
21. **`assetFileNameSchema` and `assetSizeBytesSchema` add bounds §3 did not spell out**: 1..255
    characters with no path separators, control characters, `.` or `..`; and a minimum of one byte,
    because a zero-byte object has no signature to sniff and could only ever be quarantined.

### Wave B (API and the two wave-A gaps)

22. **The `s3` presigned PUT now signs `content-length`** with the exact declared size, so
    `X-Amz-SignedHeaders` is `content-length;content-type;host` and the endpoint refuses a body of
    any other length with `SignatureDoesNotMatch`, storing nothing. Wave A shipped it signing only
    `content-type` and recorded that the edge "cannot refuse an oversized body"; that was wrong, and
    the gap let any holder of a valid intent fill a free-tier bucket (plan §13). `UploadIntent.headers`
    still carries only `content-type`, because `Content-Length` is a forbidden header name for
    `fetch` and the browser sets it from the body. `head()` and `read()` keep their after-the-fact
    checks as defence in depth. Proved against a real MinIO endpoint, including a mutation check that
    removing the signed header fails the three new assertions.
23. **§5.2.1's SQL was insecure as drafted** and has been corrected in place. It filtered only on the
    caller-supplied `p_store_id`, which under SECURITY DEFINER is a cross-tenant read primitive. The
    shipped body also requires `a.store_id = veilcommerce_current_store_id()`.
24. **`productAssetsRepository.listVerifiedPublicMetadata` was deleted, not kept.** Its only possible
    caller would have had to hold a full tenant scope to use it, and the dashboard already sees
    everything through `listForProduct`.
25. **`getPublishedProductBySlug` returns `PublicProductDetailRow`** (the public row plus `id`),
    because nothing else in the public path produced a product id and §5.2.1 was unusable without
    one. The id is the same server-side bridge §7.2 already blesses for `PublicStoreRow.id`, and the
    DTO schema never declaring it is the enforcement point.
26. **The migration race is fixed in `runMigrations`, not in the tests.** Migration 0001's
    `ALTER ROLE ... BYPASSRLS` touches cluster-wide `pg_authid`, so two databases migrating at once
    fail with SQLSTATE XX000 "tuple concurrently updated" — which made the api suite fail two runs in
    three. An advisory lock does **not** fix it: PostgreSQL puts the database OID in the advisory lock
    tag, so the same key in two databases is two different locks (verified empirically on Postgres 17
    — both callers acquired at once). `runMigrations` therefore keeps a per-database advisory lock,
    which is still worth having for two processes on one database, and adds a bounded retry with
    jittered backoff for the cross-database catalogue race. Six concurrent migrations across six
    databases now all succeed, and the api suite passed four consecutive runs.
27. **`routerOptions.maxParamLength` raised from 100 to 2048** at the root instance, because a sink
    token is about 400 characters and every real sink PUT returned `414` otherwise. This widens every
    route parameter, not only the token; all id parameters are zod-validated immediately after.
28. **`403 TENANT_SCOPE_VIOLATION` is now used**, resolving the contract `routes.md` had advertised
    for "M2+" and nothing implemented: an asset that is visible to the caller but hangs off a
    different product of the **same** store answers it with `details.reason = 'product_mismatch'`.
    Anything invisible stays a byte-identical `404`. The product routes deliberately do not use it,
    because distinguishing "wrong store" from "missing" there would itself be the existence leak the
    404 rule prevents.
29. **All four asset routes require a manager role**, matching the mutating product routes; §7.1 did
    not spell the role out.
30. **The object key's `{assetId}` segment is a fresh server-generated upload id**, not
    `product_assets.id`, because the row id is minted inside Postgres. The key stays unguessable,
    tenant-scoped and version-scoped, but key and row id are not the same value.
31. **The sink's declared-length refusal is a scope-local `onRequest` hook**, not handler code:
    Fastify's content-type parser rejects on `content-length` versus `bodyLimit` before any handler
    runs and returns a bare `413` with no body, so the hook gets in first to return a
    machine-readable reason. The handler still re-checks the bytes actually received.
32. **Quarantine deletes the stored bytes before marking the row.** If the delete throws, the row is
    still marked and an orphan object can survive in the bucket; the alternative ordering leaves a
    `pending` row pointing at hostile bytes, which is worse. An orphan sweep is an M6 item.
33. **`QUARANTINE_REASONS.size_mismatch` is unreachable in M2** — the pending row stores no
    client-declared size, the `s3` driver pins the length at the edge and the sink enforces its own
    ceiling — so `too_large` covers every reachable size failure. The constant stays for M6.
34. **MinIO could not be pulled from Docker Hub.** `minio/minio` and `minio/mc` now return
    `401 UNAUTHORIZED` on the manifest for anonymous clients, so wave B proved the byte ceiling
    against `bitnamilegacy/minio` started by hand. The compose `storage` profile is being repaired in
    wave C.

### Close-out (web, docs and the fixes the end-to-end run forced)

35. **`NEXT_PUBLIC_API_BASE_URL` is now unset by default.** `.env.example` shipped
    `http://localhost:4000`, which was harmless through M1 because no M1 page called the API from the
    browser. M2's upload island does, so every upload failed with "the server could not be reached":
    the browser was posting to a standalone API that is not running, and would have been refused by
    the CSRF guard as cross-site even if it were. The variable is now commented out with the reason,
    and `apps/web/README.md` already stated the same rule.
36. **Authorisation runs before the storage capability check.** All three mutating asset handlers
    called `requireStoragePort` immediately after `requireUser`, so a cross-tenant caller received
    `503 storage_not_configured` — which confirms that the store exists — instead of the
    byte-identical `404`. The order is now identity (401) → visibility (404) → role (403) →
    capability (503), asserted for all three routes in `assets.integration.test.ts` (a mutation check
    confirmed the new assertion fails against the old ordering).
37. **`RATE_LIMIT_MAX` added to the API env.** The global ceiling was a hard-coded 120/min. When the
    API runs in-process inside the web app and no platform header carries the visitor's address, every
    server-rendered call is keyed by the loopback peer, so a whole Playwright run shares one bucket: a
    429 became a 500 page and made the suite order-dependent (two specs failed, one needed three
    attempts). `playwright.config.ts` now raises the ceiling for its own server only. Default,
    production behaviour and the `apps/api` limiter tests are unchanged; §4's variable list grows by
    one.
38. **The public catalogue cursor is keyed on `(created_at, slug)`, not `(created_at, id)`.** The
    grid dropped the product id from `items` but then handed the same id back inside `nextCursor`,
    which is part of a response body — so "no ids of any kind" was not true. `(store_id, slug)` is
    unique and every slug on the page is already public, so the slug is an equally stable tiebreaker.
    The merchant list still keys on the id.
39. **`contentHash` is in `LOG_REDACT_PATHS`.** Nothing logs it today; it is listed so that a future
    handler adding a verdict to its log line cannot start.
40. **The landing page's milestone badge is derived from `MILESTONES`.** It was the literal
    `M1 in progress` and stayed wrong for the whole of M2's implementation; `currentMilestoneLabel()`
    now reads the table that the roadmap below it already renders.
41. **The compose `storage` profile is repaired** (wave C), closing deviation 34: `minio` is pinned to
    `bitnamilegacy/minio:2025.7.23-debian-12-r5` by digest, the separate `mc` job is gone because that
    image is unpullable too, and the server creates its own private bucket. The live suite passes 8/8
    against it.
