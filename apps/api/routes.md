# @veilcommerce/api route contract

Source of truth: BUILD_MVP_PLAN.md section 5 ("API surface (versioned `/v1`)") plus the M1 design
(`docs/M1_DESIGN.md` §4, normative for the auth and store routes). This file lists what the API
**will** expose and what it exposes **today**. Anything not marked live or implemented currently
answers with the standard `404 NOT_FOUND` envelope; no route pretends to work.

## Where the API runs (ADR-0010)

The same Fastify `buildServer()` instance is served in two ways:

- **Standalone** on `${API_BIND_HOST}:${API_PORT}` (`pnpm dev`, `:4000` locally; the esbuild bundle
  for a container). Paths are as written below (`/health`, `/v1/...`).
- **Inside `apps/web`** as the Next.js route handler `app/api/[[...path]]/route.ts`, which forwards
  every `/api/*` request with `app.inject()` after removing the `/api` prefix. On Vercel this is the
  only deployment: `https://midnight-shopify.vercel.app/api/v1/meta` is `GET /v1/meta`. Responses
  are byte-identical to the standalone server except that Next's security headers win over helmet's
  same-named headers (`X-Frame-Options`, HSTS), and except for the two answers below.

Two requests never reach Fastify on the bridge:

- **`GET` / `HEAD /api/health`** is answered by the Next route handler itself, before the instance is
  built, as a static liveness response: `200 { status: 'ok', service: 'api', hosted: 'vercel-function' }`
  (`HEAD`: headers only), so a probe succeeds even while Postgres is suspended or the instance
  cannot be built. `GET /api/ready` **does** reach Fastify and needs the database (503 when it is
  unreachable). The standalone `GET /health` is always the Fastify route.
- A request whose `content-length` declares a body larger than **1 MiB** (`MAX_BODY_BYTES`, Fastify's
  `bodyLimit`) is refused with `413 PAYLOAD_TOO_LARGE` **before the stream is read**. A missing or
  malformed `content-length` leaves the limit to Fastify, which enforces it on the bytes received.

When the instance cannot be built at all (bad env, unreachable Postgres, a refused database login)
the handler answers `503 { error: { code: 'UPSTREAM_UNAVAILABLE', ... } }` and the next request
retries.

Next.js server components and server actions do **not** call this API over HTTP. They call the same
cached instance in-process (`apps/web/lib/api/server.ts` → `inject`), forwarding the incoming
`cookie` header and applying `set-cookie` from the reply. Browser code (none in M1) uses the
same-origin path `/api` (`NEXT_PUBLIC_API_BASE_URL ?? '/api'`).

## Conventions (apply to every route, including the ones below)

- Base path `/v1`. Breaking changes get a new prefix; `/v1` stays frozen once M1 ships. The auth
  routes below were added in M1, before the freeze.
- Request/response bodies are validated at runtime with Zod schemas (fastify-type-provider-zod);
  the M1 request schemas are exported from `@veilcommerce/shared` (`schemas/accounts.ts`,
  `schemas/stores.ts`) so the web forms reuse them. Invalid input yields `400 VALIDATION_FAILED`
  with `details.issues[]`. Dates are ISO-8601 UTC strings.
- Error envelope: `{ "error": { "code", "message", "requestId", "details"? } }`. Codes are the
  `ERROR_CODES` table in `@veilcommerce/shared`; each code maps to exactly one HTTP status.
- Every response carries `x-request-id`; send one upstream (`[A-Za-z0-9._-]{1,128}`) to correlate.
- Rate limits: global 120 req/min per client IP with `x-ratelimit-*` headers; `POST /v1/auth/register`
  and `POST /v1/auth/login` 10 req/min per IP; webhooks use the stricter per-route policy in
  `src/routes/v1/webhooks.ts`. 429 => `RATE_LIMITED` + `retry-after`. On Vercel the counters are
  per function instance (ADR-0010, THREAT_MODEL T34). The client IP is the socket peer unless
  `TRUST_PROXY` names the proxy; on Vercel the route handler supplies it from the platform headers.
- Mutations that create money-relevant state (`POST /checkout`, payment accounts) require an
  `Idempotency-Key` header; replays with a different payload => `409 IDEMPOTENCY_CONFLICT` (M3).
- List endpoints paginate with `?cursor=&limit=` (max 100) and return `{ items, nextCursor }`
  (M1's `GET /v1/stores` returns `{ items }` without a cursor; a merchant has few stores). M2's
  product lists are the first real users of the convention; `nextCursor` is `null` on the last page
  and the cursor is opaque (keyset over `(created_at, id)`). A product's **asset** list is not
  paginated: it is capped at ten rows per product, so it returns `{ items }` only.
- **Identity and tenant scope** are derived server-side from the session cookie
  (`request.user = { id } | null`, ADR-0011) and then from `withUserScope(userId)` /
  `withStoreScope(storeId)` in `packages/db`. A user id, org id or `storeId` in a header or body is
  never trusted as authority; `orgId` in `POST /v1/stores` is a selector that is re-checked against
  the caller's memberships. `403 TENANT_SCOPE_VIOLATION` is used for exactly one case, added in M2: a
  resource that **is** visible to the caller's store scope but hangs off a different parent than the
  path names (an `assetId` under the wrong `productId`), which is a mismatch inside one tenant and so
  leaks no existence. Anything invisible stays a byte-identical `404`.
- **404, not 403, for invisible tenants.** A store that exists but belongs to another organisation
  is `404 NOT_FOUND` on `GET`/`PATCH /v1/stores/:id` and `404` on `GET /v1/public/stores/:slug`
  while it is `draft` or `archived`: RLS hides the row and the API does not distinguish "missing"
  from "not yours". `403 FORBIDDEN` is reserved for a user who **can** see the resource but lacks
  the role (a `member` patching a store, a non-manager creating a store in an org they belong to).
- CORS allows exactly `APP_BASE_URL`. Webhooks are server-to-server and ignore CORS.

### Session cookie and CSRF (M1, ADR-0011)

- Cookie `vc_session=<32 random bytes>`; `HttpOnly; Path=/; SameSite=Lax; Max-Age=<SESSION_TTL>`
  (`SESSION_TTL_HOURS`, default 720 h); `Secure` when `APP_BASE_URL` is https or
  `APP_ENV !== 'local'`. Set by register and login (201/200), cleared with `Max-Age=0` by logout.
  Only a SHA-256 hash of the token is stored (`sessions.token_hash`).
- Routes marked "cookie" below answer `401 UNAUTHENTICATED` without a valid, unexpired, unrevoked
  session. There is no bearer-token alternative in M1.
- **CSRF rule** (decision matrix: `src/plugins/csrf.ts` header). `POST`, `PUT`, `PATCH` and
  `DELETE` are guarded; `GET`, `HEAD` and `OPTIONS` never are. A refusal is `403 FORBIDDEN` with
  `details.reason = "csrf"`.
  - **With the cookie:** send `Sec-Fetch-Site: same-origin` or `none`, **or** an `Origin` header
    (fallback: the `Referer`'s origin) equal to `APP_BASE_URL`'s origin. Neither header present =
    refused.
  - **Without the cookie** (register, login): still guarded against login CSRF. The request is
    refused when `Sec-Fetch-Site` is present and is **not** `same-origin`/`none`, **or** when
    `Origin` is present and differs from `APP_BASE_URL`'s origin. A client that sends **neither**
    header (`curl`, server-to-server) is allowed through — a cookie-less request carries no ambient
    authority — and register/login stay rate limited at 10/min per IP. The cookie-less rows never
    consult `Referer`.
  - Browsers send `Sec-Fetch-Site` automatically. Server-side callers must forward the browser's
    `Origin` / `Sec-Fetch-Site`; `curl` with a cookie needs `-H 'Origin: <APP_BASE_URL>'`.

## Infrastructure routes (M0, live)

| Method/path    | Purpose                                                                                                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`  | Liveness. Never touches dependencies.                                                                                                                                                                                      |
| `GET /ready`   | Readiness: PostgreSQL probe (`select 1` under `withPublicScope`, shared handle), Redis probe only when `REDIS_URL` is set (`not-configured` otherwise), the storage port (reported, never scored), under-pressure. 200/503 |
| `GET /v1/meta` | `{ version, environment, midnightNetworkId, simulation }`.                                                                                                                                                                 |

### `GET /ready` response body

```jsonc
{
  "status": "ok", // or "degraded"
  "checks": {
    "db": { "status": "ok", "latencyMs": 3 }, // "error" adds a short, non-sensitive `error`
    "redis": "not-configured", // or the same shape as `db` when REDIS_URL is set
    "storage": { "driver": "fs", "durable": false, "label": "<non-durable marker>" },
    "process": { "status": "ok", "underPressure": false },
  },
}
```

`status` is `degraded` (and the response `503`) when the database probe fails, when a configured
Redis probe fails, or when `@fastify/under-pressure` reports pressure.

`checks.storage` is **reported but never scored**, so it can never make `/ready` fail. It is the
static description of the port built at boot — the driver, whether its bytes survive a restart, and
the human-readable marker a non-durable driver carries — and never a bucket, an endpoint, a key or a
token (M2 design §2.5). `"not-configured"` means `createStorage` refused the configuration, in the
same presentation `redis: "not-configured"` uses; that fails only the three asset routes that touch
bytes (`503 UPSTREAM_UNAVAILABLE`, see the M2 section below) while the rest of the API keeps
working, which is why it is not a readiness failure. Nor is `durable: false`: the `fs` driver is the
documented default for local development, CI and Playwright (ADR-0012), not a degraded state — the
field exists so that a deployment quietly keeping merchant files on an ephemeral disk is visible.

## Authentication (M1, implemented; added before the `/v1` freeze)

| Method | Path                | Auth   | Body                                                                          | Success                                                              | Errors                                                                                         |
| ------ | ------------------- | ------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| POST   | `/v1/auth/register` | none   | `{ email, password (10..256), orgName? (1..120, default: email local part) }` | 201 `{ user: { id, email }, org: { id, name } }` + cookie            | 400 VALIDATION_FAILED; 409 CONFLICT `details.field = 'email'`; 429                             |
| POST   | `/v1/auth/login`    | none   | `{ email, password }`                                                         | 200 `{ user }` + cookie                                              | 401 UNAUTHENTICATED (same body for unknown email and wrong password; a dummy scrypt runs); 429 |
| POST   | `/v1/auth/logout`   | cookie | none                                                                          | 204 + cleared cookie                                                 | 401                                                                                            |
| GET    | `/v1/auth/me`       | cookie | none                                                                          | 200 `{ user: { id, email, createdAt }, orgs: [{ id, name, role }] }` | 401                                                                                            |

Registration creates the user, the credential row, one organisation (`owner_id` = the user) and
an `owner` membership in one transaction (ADR-0011). Passwords are scrypt hashes
(`scrypt$<N>$<r>$<p>$<salt>$<hash>`, N = 32768, r = 8, p = 1). No email verification or password
reset until M4.

## Versioned surface (plan section 5) and the milestone that delivers it

| Method/path                                                        | Purpose                                            | Milestone | Status                |
| ------------------------------------------------------------------ | -------------------------------------------------- | --------- | --------------------- |
| `GET /v1/meta`                                                     | Build / environment / simulation flag              | M0        | live                  |
| `GET /v1/stores`                                                   | Caller's stores with their role per item           | M1        | implemented (M1)      |
| `POST /v1/stores`                                                  | Create tenant-scoped store                         | M1        | implemented (M1)      |
| `GET /v1/stores/:id`                                               | One store the caller can see                       | M1        | implemented (M1)      |
| `PATCH /v1/stores/:id`                                             | Branding and publish settings                      | M1        | implemented (M1)      |
| `GET /v1/public/stores/:slug`                                      | Storefront shell + first page of products          | M1 / M2   | implemented (M2)      |
| `GET /v1/stores/:id/products`                                      | Caller's products (`?status&limit&cursor`)         | M2        | implemented (M2)      |
| `POST /v1/stores/:id/products`                                     | Create product                                     | M2        | implemented (M2)      |
| `GET /v1/stores/:id/products/:productId`                           | One product the caller can see                     | M2        | implemented (M2)      |
| `PATCH /v1/stores/:id/products/:productId`                         | Update product (draft/published/archived)          | M2        | implemented (M2)      |
| `GET /v1/stores/:id/products/:productId/assets`                    | Files of one product (merchant view)               | M2        | implemented (M2)      |
| `POST /v1/stores/:id/products/:productId/assets/upload-intent`     | Authorized private upload (size/type limits)       | M2        | implemented (M2)      |
| `POST /v1/stores/:id/products/:productId/assets/:assetId/complete` | Verify the stored bytes; quarantine on failure     | M2        | implemented (M2)      |
| `DELETE /v1/stores/:id/products/:productId/assets/:assetId`        | Remove a `pending`/`quarantined` upload            | M2        | implemented (M2)      |
| `PUT /v1/uploads/:token`                                           | Development upload sink (`fs`/`memory` only)       | M2        | implemented (M2, dev) |
| `GET /v1/public/stores/:slug/products`                             | Published products of one store                    | M2        | implemented (M2)      |
| `GET /v1/public/stores/:slug/products/:productSlug`                | One published product                              | M2        | implemented (M2)      |
| `POST /v1/public/stores/:slug/cart/quote`                          | Server-computed cart totals                        | M2        | implemented (M2)      |
| `POST /v1/stores/:id/payment-accounts`                             | Configure merchant adapter (encrypted secret ref)  | M3        | implemented (M3)      |
| `GET /v1/stores/:id/payment-accounts`                              | List the store's payment accounts                  | M3        | implemented (M3)      |
| `PATCH /v1/stores/:id/payment-accounts/:accountId`                 | Update / deactivate a payment account              | M3        | implemented (M3)      |
| `POST /v1/public/stores/:slug/checkout`                            | Server price snapshot + idempotent order/invoice   | M3        | implemented (M3)      |
| `GET /v1/public/stores/:slug/orders/:orderId`                      | Authorized buyer order status                      | M3        | implemented (M3)      |
| `POST /v1/webhooks/:provider/:accountRef`                          | Authenticate provider event on raw bytes           | M3        | implemented (M3)      |
| `GET /v1/stores/:id/orders`                                        | Scoped merchant orders (paginated)                 | M3        | implemented (M3)      |
| `GET /v1/stores/:id/orders/:orderId`                               | One order the caller's store owns                  | M3        | implemented (M3)      |
| `GET /v1/public/downloads/:token`                                  | Redeem a single-use magic-link download token      | M4        | implemented (M4)      |
| `POST /v1/stores/:id/orders/:orderId/exception`                    | Operator override: confirm paid, or cancel         | M4        | implemented (M4)      |
| `POST /v1/stores/:id/orders/:orderId/refund`                       | Record a refund (request/confirm/reject)           | M4        | implemented (M4)      |
| `POST /v1/entitlements/:id/credential-claim`                       | Verify entitlement + holder binding, enqueue issue | M5        | not implemented (404) |
| `POST /v1/credentials/challenge`                                   | One-time verification nonce                        | M5        | not implemented (404) |
| `POST /v1/credentials/verify`                                      | Validate proof against the current challenge       | M5        | not implemented (404) |

### M1 store routes (implemented; `docs/M1_DESIGN.md` §4.2)

| Method | Path                      | Auth   | Body / params                                                                                                                                                                            | Success                                             | Errors                                                                                                                                                                                                                                   |
| ------ | ------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/stores`              | cookie | none                                                                                                                                                                                     | 200 `{ items: StoreDto[] }` (`role` per item)       | 401                                                                                                                                                                                                                                      |
| POST   | `/v1/stores`              | cookie | `{ name (1..120), slug (storeSlugSchema, reserved slugs refused), currency? (ISO-4217, default 'USD'), orgId? }`                                                                         | 201 `StoreDto`                                      | 400 VALIDATION_FAILED (also `details.issues[].path = '/orgId'` when `orgId` was omitted and the caller owns no organisation); 403 FORBIDDEN (not a manager of `orgId`); 404 (`orgId` not visible); 409 CONFLICT `details.field = 'slug'` |
| GET    | `/v1/stores/:id`          | cookie |                                                                                                                                                                                          | 200 `StoreDto`                                      | 401; 404 NOT_FOUND (also for other tenants' stores)                                                                                                                                                                                      |
| PATCH  | `/v1/stores/:id`          | cookie | `{ name?, description? (<= 500), supportEmail? (email or null), themeJson? ({ accentColor?: '#rrggbb' }), slug? (never published yet), status? ('draft' \| 'published' \| 'archived') }` | 200 `StoreDto` (`publishedAt` set on first publish) | 400; 401; 403 FORBIDDEN (`member` role); 404; 409 INVALID_STATE_TRANSITION (slug after first publish, or a status arc that is not allowed); 409 CONFLICT slug                                                                            |
| GET    | `/v1/public/stores/:slug` | none   | `?limit` (<= 100, clamped not refused), `?cursor` (opaque keyset; empty means first page)                                                                                                | 200 `PublicStoreDto`                                | 400 VALIDATION_FAILED `details.field = 'cursor'` (forged cursor); 404 for missing, draft and archived alike                                                                                                                              |

`StoreDto = { id, orgId, slug, name, status, currency, description, supportEmail, themeJson, publishedAt, createdAt, updatedAt, role }`.
`PublicStoreDto = { slug, name, description, currency, themeJson, supportEmail, products }` (no ids, no org).

`products` is M2's extension of this M1 route (M2 design §7.2): the **first page of published
products**, byte-identical to the body of `GET /v1/public/stores/:slug/products` —
`{ items: PublicProductSummaryDto[], nextCursor }`, maximum 100, read through the same
`publicCatalogRepository.listPublishedProducts` under `withPublicStoreScope`. Follow `nextCursor` on
that route for page two. A published store with no published product answers
`products: { items: [], nextCursor: null }`, never an absent field. The route stays in
`src/routes/v1/stores.ts` rather than moving to `src/routes/v1/public-catalog.ts` because fastify
refuses a duplicate method+path at boot. No identifier appears anywhere in the body: the store id
`findPublishedBySlug` returns is the server-side bridge to the catalogue scope and a public product
summary carries no id either.

#### Slug and status rules (`packages/db/src/repositories/stores.ts`, enforced in the repository)

- **Slug.** Editable until the store is published for the **first** time; afterwards it is fixed for
  good, even if the store is later unpublished back to `draft` or archived. The key is
  `published_at IS NULL` (`canChangeSlug`), not the current `status`, so a slug that has been public
  can never be freed for another tenant. A change attempt afterwards answers
  **409 `INVALID_STATE_TRANSITION`** with `details = { field: 'slug', reason: 'published_before', status }`.
  A slug taken by another store is `409 CONFLICT` with `details.field = 'slug'`. A `slug` equal to
  the current one is a no-op.
- **Status.** `ALLOWED_STORE_TRANSITIONS`: `draft -> published | archived`; `published -> draft |
archived`; `archived -> draft` only (an archived store is restored to draft, reviewed, then
  published again). Sending the current status again is a **no-op**. Anything else answers
  **409 `INVALID_STATE_TRANSITION`** with `details = { field: 'status', from, to }`
  (`INVALID_STATE_TRANSITION` maps to HTTP 409 in `ERROR_CODES`). `publishedAt` is set on the first
  transition to `published` and is never rewritten or cleared.

### M2 asset routes (implemented; `docs/M2_DESIGN.md` §3, §7.1, §7.3)

Uploads never pass through this API. The merchant's browser asks for an **intent**, PUTs the bytes
to the URL the intent carries (Cloudflare R2 under `STORAGE_DRIVER=s3`, the development sink below
under `fs`/`memory`), and then asks the server to **complete** the upload, at which point the server
reads the stored object back to hash and sniff it. The reason is ADR-0010: a Vercel function cannot
take file bodies (4.5 MB limit, no streaming in the `inject()` bridge, 1 MiB `bodyLimit` here).

| Method | Path                                                          | Auth                                    | Body / params                                                                                                                   | Success                                                   | Errors                                                                                                                                                                                                                                                                                                                      |
| ------ | ------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/stores/:id/products/:productId/assets`                   | cookie                                  | none                                                                                                                            | 200 `{ items: ProductAssetDto[] }` (oldest version first) | 401; 404 NOT_FOUND (store or product not visible)                                                                                                                                                                                                                                                                           |
| POST   | `/v1/stores/:id/products/:productId/assets/upload-intent`     | cookie                                  | `{ fileName (1..255, no path separators or control characters), contentType (allowlist of 9), sizeBytes (1..MAX_ASSET_BYTES) }` | 201 `{ asset: ProductAssetDto, intent: UploadIntent }`    | 400 VALIDATION_FAILED (content type outside the allowlist); 401; 403 FORBIDDEN `details.reason = 'manager_role_required'`; 404; 413 PAYLOAD_TOO_LARGE `details.maxBytes`; 422 UNPROCESSABLE `details.reason = 'asset_limit_reached'` (10 per product); 503 UPSTREAM_UNAVAILABLE `details.reason = 'storage_not_configured'` |
| POST   | `/v1/stores/:id/products/:productId/assets/:assetId/complete` | cookie                                  | none                                                                                                                            | 200 `ProductAssetDto` (`verified`)                        | 401; 403 FORBIDDEN (role); 403 TENANT_SCOPE_VIOLATION `details.reason = 'product_mismatch'`; 404; 409 INVALID_STATE_TRANSITION (not `pending`, or `details.reason = 'object_missing'`); 422 UNPROCESSABLE `details = { reason: <quarantine reason>, state: 'quarantined' }`; 503                                            |
| DELETE | `/v1/stores/:id/products/:productId/assets/:assetId`          | cookie                                  | none                                                                                                                            | 204                                                       | 401; 403 (role, `product_mismatch`); 404; 409 INVALID_STATE_TRANSITION (a `verified` file is superseded, never deleted); 503                                                                                                                                                                                                |
| PUT    | `/v1/uploads/:token`                                          | none (the HMAC token is the credential) | raw bytes, any content type, `<= MAX_SINK_UPLOAD_BYTES`                                                                         | 200 `{ sizeBytes, contentType }`                          | 401 UNAUTHENTICATED `details.reason` ∈ `malformed` / `invalid_signature` / `expired`; 409 CONFLICT `nonce_replayed`; 413 PAYLOAD_TOO_LARGE; 404 when the driver is `s3`                                                                                                                                                     |

`ProductAssetDto = { id, productId, version, state, fileName, contentType, sizeBytes, contentHash, quarantineReason, intentExpiresAt, verifiedAt, createdAt, updatedAt }`.
`UploadIntent = { method: 'PUT', url, headers, expiresAt, maxBytes }`.
`sizeBytes` is a decimal **string** (the column is a `bigint`), null while `pending`.
**`object_key` appears in no response of any kind**; the response schemas simply never declare it,
which is the enforcement point (M2 design §7.6). M2 ships no route that returns asset bytes or an
address for them at all; M4's `GET /v1/public/downloads/:token` (below) is the first route that
ever does, and it does not add a signed-URL getter to `StoragePort` to do it — see that section.

#### Upload, verification and quarantine rules (`src/routes/v1/assets.ts`, `@veilcommerce/storage`)

- **Versions.** `version` is `max(version) + 1` per product, allocated when the intent is issued
  under a `SELECT … FOR UPDATE` lock on the product row, in the **same** transaction as the
  `pending` row it belongs to. Monotonic but **not gapless**: an abandoned intent burns a number,
  because the object key must be fixed before any byte is PUT. A `verified` version is immutable;
  re-uploading produces a new version.
- **States.** `pending -> verified` on success, `pending -> quarantined` on failure. There is no
  transition out of `quarantined` in M2, and only a `verified` asset lets a product be published.
- **What `complete` does, in order:** load the `pending` row under the store scope; `head()` the
  object (absent is a 409, oversized is a quarantine); stream the bytes **once**, computing SHA-256
  and keeping the first 64 bytes, aborting as soon as the ceiling is passed so a lying
  `content-length` cannot force an unbounded read; require the signature to match the declared
  content type (and the whole body to decode as UTF-8 for `text/*`); then persist `content_hash`,
  `size_bytes`, `verified_at` and the `verified` state, with an `audit_events` row.
- **Quarantine** deletes the stored object and keeps the row with a machine-readable
  `quarantine_reason`: `content_type_not_allowed`, `object_missing`, `size_mismatch`, `too_large`,
  `signature_mismatch` or `not_utf8`. The same code is returned in `details.reason` of the 422.
- **This is byte verification, not malware scanning.** A signature-correct PDF carrying a malicious
  payload passes; a real scanner is an M6 item (ADR-0012 decision 7).
- **Ceilings.** `MAX_ASSET_BYTES` (50 MiB default) applies on `s3`; through the development sink the
  effective ceiling is `MAX_SINK_UPLOAD_BYTES` (1 MiB default, the ADR-0010 bridge limit). Both are
  reported in the intent's `maxBytes` so the browser can refuse early.
- **Limits.** At most 10 assets per product in a non-`quarantined` state; a quarantined row does not
  count, so ten failed uploads cannot lock a merchant out of their own product.
- **Rate limits.** `upload-intent` is 30/min/IP, because each intent allocates a version number;
  `PUT /v1/uploads/:token` is 60/min/IP. Both via `config: { rateLimit }`.
- **Storage unconfigured** (`STORAGE_DRIVER=s3` with a missing `R2_*`, `fs`/`memory` without
  `STORAGE_SINK_SECRET`, or a non-durable driver outside `APP_ENV=local` / `NODE_ENV=test`) answers
  `503 UPSTREAM_UNAVAILABLE` naming the configuration, on the three routes that touch bytes. Reading
  the asset list keeps working, as does the rest of the API (M2 design §2.4). `GET /ready` reports
  the same fact as `checks.storage` — see the response shape below.

#### `PUT /v1/uploads/:token` is a development affordance

It exists because local development, CI and Playwright have no object storage and because a function
cannot take file bodies. It is **not** part of the production upload path: under
`STORAGE_DRIVER=s3` the route is not registered at all and answers the standard `404`. Its guards:

- registered only when the active port is non-durable, and refused unless `APP_ENV=local` or
  `NODE_ENV=test`;
- its own encapsulated plugin scope with its own raw-body parser (the mechanism `/v1/webhooks` uses);
  `@fastify/multipart` is not a dependency and must not become one;
- cookie-less: an HMAC-SHA256 token over `{ key, maxBytes, contentType, expiresAt, nonce }` keyed by
  `STORAGE_SINK_SECRET`, compared in constant time, expiring, and accepted exactly **once** (a
  replay is `409 CONFLICT`). The handler never reads `request.user`;
- the only entry in the CSRF exemption (`CSRF_EXEMPT_ROUTES`), matched by its route **template**, never
  by a path pattern;
- `content-length` **and** the received length are both checked against the ceiling;
- still rate limited.

A sink token embeds the object key, so a token is as sensitive as a key: neither it nor a presigned
URL nor an object key is ever logged (M2 design §2.5, THREAT_MODEL T17). `curl` against the sink
needs no `Origin`; every other mutating route does.

### M3 checkout, payment-accounts, orders and webhooks (implemented; `docs/M3_DESIGN.md`)

| Method | Path                                         | Auth                              | Body / params                                                                                                                          | Success                                                                                                                                                                                                                                       | Errors                                                                                                                                                                                                                                                                                       |
| ------ | -------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/v1/public/stores/:slug/checkout`           | none                              | `checkoutBodySchema`: `{ storeSlug, lines: [{productSlug, quantity}], customerEmail, provider, returnUrl, cancelUrl, idempotencyKey }` | 201 `CheckoutResultDto = { order: OrderDto, paymentAttempt: PaymentAttemptDto, downloads: DownloadLinkDto[] }` (`downloads` is always `[]` from this route — an order is never already `fulfilled` at creation; M4 adds the field, see below) | 400 VALIDATION_FAILED (`storeSlug` mismatch, or the same cart-quote failure mapping); 404 (unknown/draft/archived product line, unknown store); 409 IDEMPOTENCY_CONFLICT (same key, different provider); 503 UPSTREAM_UNAVAILABLE (no active payment account, or the adapter itself refuses) |
| GET    | `/v1/public/stores/:slug/orders/:orderId`    | none                              | none                                                                                                                                   | 200 `CheckoutResultDto` (MOST RECENT attempt; `downloads` is populated once `order.status === 'fulfilled'` — see M4 below)                                                                                                                    | 404 (unknown order; byte-identical to the merchant-side 404)                                                                                                                                                                                                                                 |
| GET    | `/v1/stores/:id/orders`                      | cookie                            | `?status&limit&cursor`                                                                                                                 | 200 `{ items: MerchantOrderDto[], nextCursor }` (`MerchantOrderDto` carries `refundStatus` since M4)                                                                                                                                          | 401; 404                                                                                                                                                                                                                                                                                     |
| GET    | `/v1/stores/:id/orders/:orderId`             | cookie                            | none                                                                                                                                   | 200 `MerchantOrderDto`                                                                                                                                                                                                                        | 401; 404                                                                                                                                                                                                                                                                                     |
| POST   | `/v1/stores/:id/payment-accounts`            | cookie                            | `createPaymentAccountBodySchema`: `{ provider, externalAccountRef, secret?, settlementConfig? }`                                       | 201 `PaymentAccountDto`                                                                                                                                                                                                                       | 400; 401; 403 (role); 404; 409 CONFLICT (active duplicate)                                                                                                                                                                                                                                   |
| GET    | `/v1/stores/:id/payment-accounts`            | cookie                            | none                                                                                                                                   | 200 `{ items: PaymentAccountDto[] }`                                                                                                                                                                                                          | 401; 404                                                                                                                                                                                                                                                                                     |
| PATCH  | `/v1/stores/:id/payment-accounts/:accountId` | cookie                            | `updatePaymentAccountBodySchema`: partial, at least one field                                                                          | 200 `PaymentAccountDto`                                                                                                                                                                                                                       | 400; 401; 403; 404; 409                                                                                                                                                                                                                                                                      |
| POST   | `/v1/webhooks/:provider/:accountRef`         | none (provider signature instead) | raw bytes, provider-specific signature header(s)                                                                                       | 200 `{ received: true }`                                                                                                                                                                                                                      | 401 WEBHOOK_SIGNATURE_INVALID; 405 PAYMENT_WEBHOOKS_UNSUPPORTED (chain-watched adapters: `onchain-watcher`, `hushh`); 404 (unknown `(provider, accountRef)`); 503                                                                                                                            |

`CheckoutResultDto`/`OrderDto`/`PaymentAttemptDto`/`MerchantOrderDto`/`PaymentAccountDto`: see
`apps/api/src/lib/dto.ts`. `PaymentAttemptDto.expected`/`payTo` carry amounts as decimal-string
`AssetAmountDto` (`{ asset, network, amountBaseUnits, decimals }`); `payInstructions` is a flat
string-keyed record of buyer-facing, non-secret values only (never anything that lets someone other
than the merchant claim or redirect funds — see `Invoice.payInstructions`'s doc comment,
`packages/payments/src/adapter.ts`).

Idempotency: `body.idempotencyKey` governs both `orders` and `payment_attempts` via their own
`unique(store_id, idempotency_key)` columns. A retry with the same key returns the pair already on
record; the same key with a different `provider` is `409 IDEMPOTENCY_CONFLICT`, never a silent
overwrite.

The buyer order-status route deliberately returns the SAME `CheckoutResultDto` shape as checkout's
own `201`, not a bare `OrderDto`, so a buyer reloading the page still sees `payTo`/`payInstructions`
while the order is `pending_payment`. Unlike the plan's illustrative `GET /orders/:publicToken`, the
path parameter is the order's own id (a random `gen_random_uuid()`, 128 bits, not sequential) rather
than a separate opaque token column — the id already has the property a bearer token would add.

`/v1/webhooks/*`'s scope replaces Fastify's JSON parser with a Buffer parser (`request.rawBody`,
512 KiB limit) so a provider's signature is verified on the exact bytes it sent (plan section 6,
step 3), registered in M0 and implemented in M3. In order: resolve `(provider, accountRef)` to a
payment account (skipped for `fake`, which has none); `adapter.verifyWebhook(rawBody, headers,
accountRef)` (a chain-watched adapter rejects every call here, `405`); look up the attempt by the
globally-unique `(provider, providerInvoiceId)` — this is also where `storeId` comes from for
everything downstream, never the path; `webhookEventsRepository.insertIfAbsent` durably records the
event (via `onConflictDoNothing`, never a caught unique-violation — see `docs/M3_DESIGN.md` §10
deviation 3) BEFORE any state change, so a redelivery is a no-op; `decideSettlement`
(`@veilcommerce/commerce`) turns the verified report into a transition. Every outcome — settled,
exception, unmatched, duplicate — still acknowledges `200`; only an unverifiable signature (`401`)
or a misconfigured provider (`503`) answers with an error, both before anything is durably
recorded. A worker-side reconciliation sweep (`apps/worker/src/reconcile/payment-sweep.ts`) applies
the identical decision from `adapter.getInvoice` polling, for missed webhooks and for the two
providers (`onchain-watcher`, `hushh`) that have no webhooks at all; see `docs/M3_DESIGN.md` §7.

`fake` — a visibly labelled SIMULATION, never a provider — is the only adapter this environment has
ever exercised end to end. `request-network`, `onchain-watcher` and `hushh` are implemented against
their documented contracts but OWNER-BLOCKED from live exercise (no sandbox credentials, no funded
test wallet, no reachable RPC/indexer) — see `docs/M3_REPORT.md`.

### M4 downloads, exception resolution and refunds (implemented; `docs/M4_DESIGN.md`)

| Method | Path                                       | Auth                            | Body / params                                                                                            | Success                                                          | Errors                                                                                                                                                  |
| ------ | ------------------------------------------ | ------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/public/downloads/:token`              | none (bearer token in the path) | none                                                                                                     | 200 `<bytes>` with the real `content-type`/`content-disposition` | 404 NOT_FOUND — unknown, expired, exhausted (`use_count >= max_uses`), a revoked entitlement, or an unverified asset all answer the byte-identical body |
| POST   | `/v1/stores/:id/orders/:orderId/exception` | cookie, manager                 | `{ decision: 'confirm_paid', settledAmount: <digits-only base-units string> } \| { decision: 'cancel' }` | 200 `MerchantOrderDto`                                           | 401; 403 (not a manager); 404; 409 INVALID_STATE_TRANSITION (order not `payment_exception`, or its latest attempt not `exception`)                      |
| POST   | `/v1/stores/:id/orders/:orderId/refund`    | cookie, manager                 | `{ action: 'request' \| 'confirm' \| 'reject', note?: string }`                                          | 200 `MerchantOrderDto`                                           | 401; 403; 404; 409 INVALID_STATE_TRANSITION (a move `canTransitionRefund` refuses)                                                                      |

No new route adds a signed-URL getter anywhere: `StoragePort` still has none. `GET
/v1/public/downloads/:token` has **no `:slug` segment**, unlike every other public route —
`download_tokens.token_hash` is globally unique, so the raw bearer token alone is the full lookup
key and resolves its own store, the same way webhook ingress discovers `storeId` from the payment
attempt it looks up rather than from the URL. Validation (token usable, entitlement `active`, asset
`verified`) and the single-use `use_count` increment happen in ONE transaction — the repository's
`WHERE use_count < max_uses` clause on that UPDATE is the actual concurrency guard, not a prior
`SELECT` — and the (potentially large) object read happens OUTSIDE that transaction, so a slow or
failing stream never holds a database connection for the download's duration. A token is never
reused: the raw bearer secret is generated once, handed to the caller, and only its SHA-256 hash is
ever persisted, so there is no "peek" or "reuse an existing token" operation anywhere in the system
— every caller that needs a working link (the delivery worker, the buyer order-status route) mints
a fresh one on every call, which is harmless (an extra un-delivered token, bounded by `max_uses` and
`expires_at`) rather than a correctness problem.

`POST .../exception`'s `confirm_paid` is an explicit OPERATOR OVERRIDE of automatic settlement
(`decideSettlement`, M3), not a re-verification by this platform — see `docs/THREAT_MODEL.md` §3.12.
`settledAmount` is required and never defaulted; the move is audit-logged twice, once by
`paymentAttemptsRepository.transition`'s own `payment_attempt.settled` row and once more explicitly
with `metadata.operatorOverride: true`. Both decisions require the order to already be in
`payment_exception`, checked by the route itself (not merely by `canTransitionOrder`, which alone
would also permit the illustrative-but-wrong `pending_payment -> paid`).

`POST .../refund` is, per the plan's non-custodial design, a RECORD of a refund the merchant
executed off-platform through whatever rail they paid the buyer back on — it moves no money itself,
exactly like `payment_accounts` never holds merchant funds either. `confirm` additionally revokes
every `entitlements` row for the order (`state = 'revoked'`); no `download_tokens` row needs a
separate action because the download route above re-checks the owning entitlement's state on every
redemption, so revocation takes effect immediately.

### M5 Midnight credential claim (implemented; `docs/M5_DESIGN.md`)

| Method | Path                                                                                   | Auth                                              | Body / params                                              | Success                    | Errors                                                                                                                                          |
| ------ | -------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/v1/public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-claim` | none (the order id in the path is the capability) | `{ commitment: <64-hex-char string, with or without 0x> }` | 200 `PrivacyCredentialDto` | 400 BAD_REQUEST (malformed commitment); 404 NOT_FOUND (unknown store/order, an entitlement from a different order, or one that is not `active`) |

Nested under the order path, not the plan's illustrative bare `/entitlements/:id/credential-claim`
— the order id doubles as the capability every other buyer-facing order/download route already
relies on, so knowing an entitlement id alone is never enough. Idempotent per entitlement
(`privacy_credentials_entitlement_id_unique`): a second claim for the same entitlement, even with a
different `commitment`, returns the SAME row — the first commitment submitted wins, and only the
first claim enqueues the worker's `issue_credential` job (`privacyCredentialsRepository.
claimForEntitlement`, one transaction, same pairing `fulfillmentRepository.fulfillOrder` already
uses for entitlements + delivery). `commitment` crosses the wire as 32-byte hex computed entirely
on the buyer's device from a holder secret this platform never sees (plan section 7); no web UI
computes it yet (docs/M5_DESIGN.md §6 — deferred, the same WASM-bundling blocker the M0 spike
flagged for Next.js + ledger WASM), so this route exists ahead of the UI that will call it.

## Not an API concern

Public/merchant pages (`/`, `/register`, `/login`, `/dashboard/...`, `/s/[slug]/...`,
`/downloads/[token]`, `/account/credentials`, `/admin`) are Next.js routes in `apps/web`. On the
server they call this API in-process through `inject` (never over HTTP to their own deployment
URL); from the browser they would use the same-origin `/api` path served by the route handler. The
buyer-facing `/downloads/[token]` page never calls `GET /v1/public/downloads/:token` itself on page
load — that route is single-use, so a page-load probe would silently spend part of a legitimate
token's bounded budget before the buyer ever pressed a button; the real request happens client-side,
once, only when the buyer presses "Download file" (`apps/web/components/download-button.tsx`).
