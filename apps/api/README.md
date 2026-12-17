# @veilcommerce/api

Fastify 5 REST API and webhook ingress for VeilCommerce. **Milestones M0-M4 done, M5 not started**:
the catalogue (products with exact integer pricing, private file uploads with server-side byte
verification and quarantine, the published-only storefront and a server-computed cart quote, M2);
checkout against a `PaymentAdapter`, server-side pricing, signed webhook ingress and worker
reconciliation (M3); entitlement minting, signed downloads, transactional email and merchant
exception/refund routes (M4) - on top of M1's built-in accounts, server-side sessions and
tenant-scoped store management. See [routes.md](./routes.md) for what exists today versus the
M1-M5 contract, and `docs/M2_DESIGN.md`/`docs/M3_DESIGN.md`/`docs/M4_DESIGN.md` for each
milestone's normative contract (ADR-0012 for the storage port).

## Where it runs

The same `buildServer()` instance is served two ways (ADR-0010):

- **Standalone** (`src/index.ts`): `pnpm --filter @veilcommerce/api dev`, `${API_BIND_HOST}:${API_PORT}`
  (default `127.0.0.1:4000`), or the esbuild bundle for a container.
- **Inside apps/web** as the Next.js route handler `app/api/[[...path]]/route.ts`, which builds the
  instance once per function instance and forwards every `/api/*` request with `app.inject()`. On
  Vercel this is the only deployment. The bridge builds its own `ApiEnv` with `loadApiEnv` and calls
  `buildServer({ env })`; the server then owns the database pool (`max: 3` when `VERCEL=1`).

## What the server does

- **Configuration**: callers validate the environment with `@veilcommerce/config` `loadApiEnv()`
  (the narrow API schema: `APP_BASE_URL`, `DATABASE_URL`, optional `REDIS_URL`, `SESSION_TTL_HOURS`,
  `TRUST_PROXY`, the Midnight / payment guard fields) and pass the result as `env`. Every problem is
  reported in one message; a mainnet network id is refused unconditionally and live payment settings
  are refused outside an armed production deployment. `API_PORT` / `API_BIND_HOST` are read by the
  standalone entrypoint only.
- **Database handle**: `app.db` is a `@veilcommerce/db` `DbHandle`. When `buildServer` is not given
  one it creates it from `env.DATABASE_URL` (pool `max` 3 on Vercel, 5 elsewhere) and closes it in
  `onClose`; a caller-supplied handle is shared and never closed by the server. Request handlers
  only ever use it through `withUserScope` / `withPublicScope`, never the raw client.
- **Object storage** (`src/storage.ts`, `@veilcommerce/storage`, ADR-0012): `app.storage` is built
  once per instance on the **root** Fastify instance (route modules are plain plugins, so a
  decoration made inside one is invisible elsewhere). `src/storage.ts` is the only place that maps
  environment to `createStorage(options)` and it never throws: a refused configuration - a missing
  `R2_*` with `STORAGE_DRIVER=s3`, no `STORAGE_SINK_SECRET` for `fs`/`memory`, or a non-durable
  driver outside `APP_ENV=local` / `NODE_ENV=test` (`assertDurableStorage`) - leaves
  `app.storage.configured === false`, which makes the three asset routes that touch bytes answer
  `503 UPSTREAM_UNAVAILABLE` naming the variable while the rest of the API keeps serving (M2 design
  §2.4). The development upload sink `PUT /v1/uploads/:token` is registered **only** when the active
  port is non-durable; under `s3` it does not exist. No module outside `@veilcommerce/storage` may
  import an S3 client or construct an object URL, and no route returns asset bytes or an address for
  them: signed downloads arrive in M4 beside the entitlement check that guards them.
- **Connection-role check** (THREAT_MODEL T1): `assertRestrictedLogin(app.db, { appEnv })` runs
  once during `buildServer`, before any route accepts traffic. Outside `APP_ENV=local` a superuser,
  `BYPASSRLS` or table-owning login makes `buildServer` reject (and releases the pool); locally the
  dev superuser is tolerated with one warning. `skipLoginCheck: true` exists for unit tests with a
  stub handle only.
- **Sessions** (`src/plugins/session.ts`, ADR-0011): cookie `vc_session` = 32 random bytes
  (base64url, 43 chars); only its hex SHA-256 is stored (`sessions.token_hash`). On every request the
  cookie, when present and well-formed, is resolved through `sessionsRepository.resolveSession`
  under `withPublicScope` (the SECURITY DEFINER lookup) and `request.user = { id } | null` is set.
  No header or body field is ever consulted for a user id. Cookie attributes: `HttpOnly; Path=/;
SameSite=Lax; Max-Age=SESSION_TTL_HOURS*3600`, plus `Secure` when `APP_BASE_URL` is https **or**
  `APP_ENV !== 'local'`. `requireUser(request)` throws `401 UNAUTHENTICATED`.
- **CSRF guard** (`src/plugins/csrf.ts`, THREAT_MODEL T15): `POST`/`PUT`/`PATCH`/`DELETE` requests
  that carry the session cookie must send `Sec-Fetch-Site: same-origin` or `none`, or an `Origin`
  (fallback: `Referer` origin) equal to `APP_BASE_URL`'s origin; otherwise `403 FORBIDDEN` with
  `details.reason = "csrf"`. **Cookie-less** mutations (register, login) are guarded too, against
  login CSRF: refused when `Sec-Fetch-Site` is present and is not `same-origin`/`none`, or when
  `Origin` is present and differs from `APP_BASE_URL`; a client that sends neither header
  (`curl`, server-to-server) is allowed and rate limited instead. The guard runs before session
  resolution so a rejected request costs no database round trip. Server-side callers (the Next.js
  server actions, `curl`) must send `Origin: <APP_BASE_URL>` or forward the browser's
  `Sec-Fetch-Site`. Full matrix: [routes.md](./routes.md) and the `src/plugins/csrf.ts` header.
- **Passwords** (`src/lib/passwords.ts`): `node:crypto` scrypt, N = 32768, r = 8, p = 1, 32-byte
  salt and key, stored as `scrypt$N$r$p$salt_b64$hash_b64`; `verifyPassword` uses `timingSafeEqual`
  and never throws on a malformed stored value. A login for an unknown e-mail verifies against the
  precomputed `DUMMY_HASH` so both failure paths cost one scrypt and return the same 401 body.
- **Logging**: pino with redaction of `authorization`, `cookie`, `x-api-key`, `set-cookie`, and any
  `secret`/`password`/`token`/`apiKey` field. M2 adds object storage to that list (design §2.5,
  THREAT_MODEL T17): `objectKey` / `object_key`, `intent.url`, `uploadUrl`, `signedUrl` and
  `sinkToken`, in both the flat and the `*.`-prefixed form, because pino's `*` matches exactly one
  level. A sink token also travels in the request line, which no redaction path can reach, so the
  `req` serializer rewrites `PUT /v1/uploads/<token>` to `/v1/uploads/[Redacted]`
  (`redactSensitiveUrl`). Auth and asset events are logged at `info` with user / store / product /
  asset ids only - never an e-mail address, an object key, a presigned URL or a token.
  `pino-pretty` only when `NODE_ENV!=production` and stdout is a TTY. Pass `logger` to reuse an
  existing pino instance (the Vercel bridge may) - it keeps its own serializers, which is why the
  asset routes and the sink never pass a key or a token to the logger in the first place.
- **Request ids**: `x-request-id` is echoed when well-formed (`[A-Za-z0-9._-]{1,128}`), otherwise
  a UUID is minted. Every error envelope carries it.
- **Hardening**: `@fastify/helmet`, `@fastify/cors` (only `APP_BASE_URL`, credentials on),
  `@fastify/rate-limit` (120/min global; register and login 10/min per IP via route config;
  unknown routes are limited too), `@fastify/under-pressure`, `@fastify/sensible`,
  `@fastify/cookie`.
- **Proxy trust is explicit**: Fastify `trustProxy` is driven by `TRUST_PROXY` (`false` default,
  `true`, or a comma-separated list of IPs/CIDRs). With the default, `request.ip` is the socket peer
  and `X-Forwarded-For` is ignored (THREAT_MODEL T16/T19). On Vercel the route handler supplies the
  client address to `inject` itself.
- **Runtime schemas**: `fastify-type-provider-zod` 7 with Zod 4. Request bodies use the schemas
  exported from `@veilcommerce/shared` (`registerBodySchema`, `loginBodySchema`,
  `createStoreBodySchema`, `updateStoreBodySchema`); responses are serialised through the DTO
  schemas in `src/lib/dto.ts`, so a field that is not declared there (an `id` on the public store
  projection, say) can never reach a client.
- **Error envelope**: `{ error: { code, message, requestId, details? } }` using
  `@veilcommerce/shared` `AppError`/`ERROR_CODES`. Zod validation errors become
  `400 VALIDATION_FAILED` with `details.issues[]` (`path` like `/email`); repository conflicts are
  `409 CONFLICT` with `details.field` (`email`, `slug`); framework errors are mapped to stable codes;
  anything else is an opaque `500 INTERNAL`. Stack traces are never serialized.

## Routes (M1 and M2)

| Method | Path                                                          | Auth   | Success                                                                         |
| ------ | ------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------- |
| GET    | `/health`                                                     | none   | liveness                                                                        |
| GET    | `/ready`                                                      | none   | Postgres via `app.db`; Redis when `REDIS_URL` set; storage reported             |
| GET    | `/v1/meta`                                                    | none   | build / environment / simulation flag                                           |
| POST   | `/v1/auth/register`                                           | none   | 201 `{ user, org }` + cookie                                                    |
| POST   | `/v1/auth/login`                                              | none   | 200 `{ user }` + cookie                                                         |
| POST   | `/v1/auth/logout`                                             | cookie | 204 + cleared cookie (session row revoked)                                      |
| GET    | `/v1/auth/me`                                                 | cookie | 200 `{ user, orgs }`                                                            |
| GET    | `/v1/stores`                                                  | cookie | 200 `{ items: StoreDto[] }`                                                     |
| POST   | `/v1/stores`                                                  | cookie | 201 `StoreDto`                                                                  |
| GET    | `/v1/stores/:id`                                              | cookie | 200 `StoreDto`; 404 for anything not visible                                    |
| PATCH  | `/v1/stores/:id`                                              | cookie | 200 `StoreDto`                                                                  |
| GET    | `/v1/stores/:id/products`                                     | cookie | 200 `{ items: ProductDto[], nextCursor }`                                       |
| POST   | `/v1/stores/:id/products`                                     | cookie | 201 `ProductDto`                                                                |
| GET    | `/v1/stores/:id/products/:productId`                          | cookie | 200 `ProductDto`; 404 for anything not visible                                  |
| PATCH  | `/v1/stores/:id/products/:productId`                          | cookie | 200 `ProductDto`                                                                |
| GET    | `/v1/stores/:id/products/:productId/assets`                   | cookie | 200 `{ items: ProductAssetDto[] }`                                              |
| POST   | `/v1/stores/:id/products/:productId/assets/upload-intent`     | cookie | 201 `{ asset, intent }` (30/min/IP)                                             |
| POST   | `/v1/stores/:id/products/:productId/assets/:assetId/complete` | cookie | 200 `ProductAssetDto` (`verified`), or 422 quarantined                          |
| DELETE | `/v1/stores/:id/products/:productId/assets/:assetId`          | cookie | 204 (`pending`/`quarantined` only)                                              |
| PUT    | `/v1/uploads/:token`                                          | token  | 200 `{ sizeBytes, contentType }` - **dev sink only**                            |
| GET    | `/v1/public/stores/:slug`                                     | none   | 200 `PublicStoreDto` (+ first page of products); 404 for missing/draft/archived |
| GET    | `/v1/public/stores/:slug/products`                            | none   | 200 `{ items, nextCursor }` (published only)                                    |
| GET    | `/v1/public/stores/:slug/products/:productSlug`               | none   | 200 `PublicProductDto`; 404 for draft/archived                                  |
| POST   | `/v1/public/stores/:slug/cart/quote`                          | none   | 200 `CartQuoteDto` (server-computed totals)                                     |

Bodies, error codes and DTO shapes: [routes.md](./routes.md).

`GET /ready` answers `{ status, checks: { db, redis, storage, process } }`. Without `REDIS_URL` the
report has `checks.redis: "not-configured"` and stays `ok`. `checks.storage` follows that same
presentation and is **reported but never scored**: it is either `"not-configured"` (`createStorage`
refused the configuration) or `{ driver, durable, label? }` - the driver id, whether its bytes
survive a restart, and the non-durable marker - and never a bucket, an endpoint, a key or a token
(M2 design §2.5). Neither value can make `/ready` fail: unconfigured storage fails only the three
asset routes that touch bytes (`503`), and `durable: false` is the documented `fs` default for local
development, CI and Playwright (ADR-0012), not a degraded state. `status` is `degraded` only for a
failed database probe, a failed _configured_ Redis probe, or `@fastify/under-pressure`.

### The upload flow (M2 design §3, ADR-0012)

Uploads never pass through this API - a Vercel function cannot take file bodies (ADR-0010). The
browser asks for an intent, PUTs the bytes itself, then asks the server to complete the upload:

1. `POST …/assets/upload-intent` allocates `max(version) + 1` under a `FOR UPDATE` lock on the
   product **in the same transaction** as the `pending` row, builds the tenant-prefixed object key
   `stores/{storeId}/products/{productId}/assets/{uploadId}/v{version}/{safeFileName}`, and returns
   `{ method: 'PUT', url, headers, expiresAt, maxBytes }`.
2. The browser PUTs the bytes to `url` - a presigned R2 URL on `s3`, the development sink on
   `fs`/`memory`. The browser code is identical either way.
3. `POST …/assets/:assetId/complete` `head()`s the object, streams it **once** (SHA-256 plus the
   first 64 bytes, aborting past the ceiling so a lying `content-length` cannot force an unbounded
   read), requires the signature to match the declared content type, and then writes `content_hash`,
   `size_bytes`, `verified_at` and the `verified` state. A failure deletes the stored object and
   leaves a `quarantined` row carrying a machine-readable reason, returned as `422` with
   `details.reason`. Only a `verified` asset lets a product be published.

**This is byte verification, not malware scanning** (ADR-0012 decision 7): a signature-correct PDF
carrying a malicious payload passes. A real scanner is an M6 item.

`PUT /v1/uploads/:token` is a **development affordance**: registered only for a non-durable driver,
refused unless `APP_ENV=local` or `NODE_ENV=test`, cookie-less (an HMAC-SHA256 token over
`{ key, maxBytes, contentType, expiresAt, nonce }` keyed by `STORAGE_SINK_SECRET`, compared in
constant time and accepted exactly once), in its own plugin scope with its own raw-body parser, with
`content-length` and the received length both checked against the ceiling, rate limited at 60/min/IP,
and the single explicit entry in the CSRF exemption (matched by route template, never by a pattern).
Because its token is a few hundred characters, the server raises Fastify's `maxParamLength` from 100
to 2048; without that the router would answer `414` before any handler ran.

`PATCH /v1/stores/:id` applies two state rules from `@veilcommerce/db` (`canChangeSlug`,
`ALLOWED_STORE_TRANSITIONS`), both surfacing as `409 INVALID_STATE_TRANSITION`: the slug is editable
only until the store is published for the first time (`published_at`, not the current status), and a
status change must follow `draft -> published | archived`, `published -> draft | archived`,
`archived -> draft` (the same status again is a no-op). The exact `details` payloads are in
[routes.md](./routes.md).

## Running

```bash
cp .env.example .env            # repo root; placeholder values only
docker compose -f infra/docker-compose.yml up -d   # PostgreSQL (+ Redis, optional for the API)
pnpm db:migrate                                     # drizzle/0000-0006
pnpm --filter @veilcommerce/api dev                 # tsx watch, port API_PORT (4000)
curl -s localhost:4000/health
curl -s localhost:4000/ready | jq
curl -s -c jar -H 'content-type: application/json' \
  -d '{"email":"me@example.com","password":"correct horse battery staple"}' \
  localhost:4000/v1/auth/register
curl -s -b jar -H 'Origin: http://localhost:3000' -H 'content-type: application/json' \
  -d '{"name":"My shop","slug":"my-shop"}' localhost:4000/v1/stores
```

The whole upload flow with the default `fs` driver (`STORAGE_DRIVER=fs`, `STORAGE_SINK_SECRET` set in
`.env`); `$STORE` and `$PRODUCT` come from the two creates above:

```bash
# 1. intent: returns { asset, intent }. intent.url points at the development sink.
curl -s -b jar -H 'Origin: http://localhost:3000' -H 'content-type: application/json' \
  -d '{"fileName":"guide.pdf","contentType":"application/pdf","sizeBytes":607}' \
  "localhost:4000/v1/stores/$STORE/products/$PRODUCT/assets/upload-intent"
# 2. the bytes, straight to intent.url (no cookie, no Origin: the token is the credential)
curl -s -X PUT -H 'content-type: application/pdf' \
  --data-binary @apps/web/e2e/fixtures/sample-product.pdf "$INTENT_URL"
# 3. complete: 200 verified with the server-computed SHA-256, or 422 with a quarantine reason
curl -s -b jar -H 'Origin: http://localhost:3000' -X POST \
  "localhost:4000/v1/stores/$STORE/products/$PRODUCT/assets/$ASSET/complete"
```

`intent.url` and the token inside it are credentials: do not paste them into an issue or a log.

`src/index.ts` loads the repo-root `.env` (local only), validates with `loadApiEnv`, builds the
server (which owns the pool and the readiness probes), listens on `${API_BIND_HOST}:${API_PORT}` and
shuts down gracefully on SIGINT/SIGTERM (10 s drain, then exit 1). `API_BIND_HOST` defaults to
`127.0.0.1`; a container sets `0.0.0.0` explicitly and the process logs a warning for any
non-loopback bind. Cookie-authenticated mutations from `curl` need `-H 'Origin: <APP_BASE_URL>'`
(CSRF guard).

Built artefact (what a container would run):

```bash
pnpm --filter @veilcommerce/api build     # scripts/bundle-node-app.mjs -> dist/index.js (+ .map)
pnpm --filter @veilcommerce/api start     # node dist/index.js  (needs the build first)
```

`build` uses esbuild to inline the `@veilcommerce/*` libraries (consumed as TypeScript source
everywhere else) into one ESM file and leaves every third-party package external, so `dist/index.js`
runs under plain `node` with this package's declared `dependencies` only. A third-party package
imported through a workspace library but missing from this `package.json` fails the build with the
line to add (that is why `drizzle-orm` and `postgres`, used via `@veilcommerce/db`, are listed here).

## Scripts

| Script      | Command                                                         |
| ----------- | --------------------------------------------------------------- |
| `dev`       | `tsx watch src/index.ts`                                        |
| `build`     | `node ../../scripts/bundle-node-app.mjs` (esbuild, ESM, node22) |
| `start`     | `node dist/index.js` (run `build` first)                        |
| `typecheck` | `tsc -p tsconfig.json --noEmit`                                 |
| `lint`      | `eslint .`                                                      |
| `test`      | `vitest run`                                                    |

## Tests

`vitest` with `fastify.inject()`. Unit tests build the server with `stubDb()` (a `DbHandle` whose
every query throws) and `skipLoginCheck: true`, so they prove that a code path never reaches the
database; integration tests use the local Docker Postgres.

- `src/server.test.ts` (unit): boots from `.env.example` placeholders; `loadApiEnv` aggregates
  problems (and does not require Redis/R2/payment keys); mainnet refused; `/health` headers,
  request id, rate-limit headers and the `RATE_LIMITED` envelope; `X-Forwarded-For` ignored by
  default and honoured only with `TRUST_PROXY`; `/ready` 200 / 503 / `redis: "not-configured"`;
  `/v1/meta`; 401 envelopes for every session-protected route without a cookie and for a
  malformed cookie (no lookup); request validation before any database work; 404 / 400 / 500
  envelopes; CORS; the CSRF guard wired into the server (403 before the session lookup); and the
  storage redaction of design §2.5 - `redactSensitiveUrl` masking a sink token in a URL, every
  `LOG_REDACT_PATHS` entry censoring object keys, upload URLs and tokens through a real pino
  instance, and a real server logging `PUT /v1/uploads/<token>` as `/v1/uploads/[Redacted]`.
- `src/plugins/csrf.test.ts` (unit): the full decision matrix from the file header, plus the hook on
  a bare Fastify instance, plus the M2 exemption: `CSRF_EXEMPT_ROUTES` contains exactly
  `/v1/uploads/:token`, a cookie-carrying header-less `PUT` to it is allowed where the identical
  request to another route is a 403, and a route template that merely resembles it is not exempt.
- `src/plugins/session.test.ts` (unit): token shape and hashing; `Set-Cookie` attributes for
  issue (secure / local) and clear (`Max-Age=0`).
- `src/lib/passwords.test.ts` (unit): format and parameters, verify / refuse, malformed stored
  hashes return false, `DUMMY_HASH` never verifies.
- `src/plugins/raw-body.test.ts`: raw bytes preserved only inside the webhook scope.
- `src/readiness.test.ts`: probe timeouts, error sanitisation, under-pressure degradation,
  `not-configured`, the storage entry (driver + durability, reported and never scored, plus the
  `resolveApiStorage` projection for a working and a refused configuration), and an **integration**
  check of the real Postgres (through a `DbHandle`) and Redis probes.
- `src/assets.integration.test.ts` (**integration**, design §3 and §7.3): a throw-away database plus
  a real `fs` driver writing real bytes into a temp directory. Proves the whole upload flow with the
  genuine 607-byte Playwright fixture (`apps/web/e2e/fixtures/sample-product.pdf`) and asserts the
  server recomputes its exact SHA-256 `defec041…65e4` from the stored object; the quarantine branch
  with an ELF header declared as `application/pdf` (`quarantined`, reason `signature_mismatch`,
  stored object deleted); an object grown past the ceiling behind the API's back (`too_large`);
  `complete` before any bytes arrived (409 `object_missing`); a second `complete` on a verified asset
  (409); the eleventh asset (422 `asset_limit_reached`); a declared size over the ceiling (413); a
  content type outside the allowlist (400); a forged and a malformed sink token (401), a replayed
  nonce (409) and an oversized body by both `content-length` and the stream (413); the CSRF
  exemption; `404` for another tenant's asset byte-identically to a missing one and `403
TENANT_SCOPE_VIOLATION` for an asset under the wrong product; delete of a `pending` asset (204, with
  its object) and the refusal to delete a `verified` one (409); the sink route **absent** under
  `STORAGE_DRIVER=s3`; and the `503` with `STORAGE_SINK_SECRET` unset while `/v1/meta`,
  `/v1/stores` and the asset list keep answering.
- `src/products.integration.test.ts` (**integration**, design §7.1): its own throw-away database and
  the merchant catalogue end to end - the create/update/transition lifecycle; a second merchant
  getting `404` and never `403` on the first's product; a plain `member` getting `403
manager_role_required`; publishing without a `verified` asset (`422`); a slug change after
  publication (`409`) rolling back the field update sent in the same PATCH; and keyset pagination
  advancing, clamping an over-large `?limit` and refusing a forged `?cursor`.
- `src/public-catalog.integration.test.ts` (**integration**, design §7.2 and §7.4): the buyer side of
  the acceptance gate. Draft and archived products and stores behind one indistinguishable `404`; a
  `pending` asset never in a public body; `GET /v1/public/stores/:slug` carrying the first page of
  published products byte-identically to `GET /v1/public/stores/:slug/products`, with the same
  `?limit`/`?cursor` behaviour and an empty page (not an absent field) for a store with nothing
  published; the cart quote recomputing every amount from the rows (a tampered unit price refused, a
  tampered total ignored, an unpublished line a `404`, a mismatched `storeSlug` a `400`); and a
  closing assertion that NO public body this suite collected contains an object key, a content hash
  or any server-side id.
- `src/v1.integration.test.ts` (**integration**, design §4.3): creates a throw-away database
  `veilcommerce_api_test_<hex>` on the compose Postgres, migrates it with `runMigrations`, builds a
  real server sharing that handle, and runs the two-tenant adversarial flow: register A, B and a
  future member; cookie attributes; 409 on a duplicate e-mail; `/me` with roles; identical 401
  bodies for wrong password and unknown e-mail; login + logout revoking exactly one session; the
  10/min login limit (11th attempt 429, other IPs unaffected); CSRF 403 on a cookie-carrying POST
  without `Origin`; A creates `alpha` (draft) and `beta` (published, `publishedAt` set once); slug
  collision 409 / reserved slug 400; PATCH validation and copy/theme/slug rules
  (`409 INVALID_STATE_TRANSITION` `{ field: 'slug', reason: 'published_before' }` once published,
  still refused after unpublishing) and the status transition map (`archived -> published` refused,
  same status a no-op); B gets `404` on GET/PATCH of both stores and `404`
  creating in A's org; a seeded `member` reads but gets `403 manager_role_required` on PATCH and
  create; `GET /v1/public/stores/:slug` 404 while draft, 200 without ids once published (with the M2
  `products` page, empty for this store), 404 when archived (same body as missing); `/ready` through
  the shared handle; `buildServer` rejects the
  superuser login under `APP_ENV=sandbox` (`assertRestrictedLogin`) and tolerates it locally.

How the integration tests get Postgres: `DATABASE_URL` from the shell, then the repo-root `.env`,
then the `.env.example` default (`postgres://veilcommerce:veilcommerce@localhost:5432/veilcommerce`).
Hosted URLs (Neon, Supabase) are refused outright because the suite creates and drops databases.
Without a reachable Postgres the suites **skip loudly** on a developer machine and **fail when `CI`
is set**, where the service is always provided.

## Layout

```
src/
  index.ts                 process entrypoint (standalone): dotenv, loadApiEnv, listen, graceful shutdown
  server.ts                buildServer(): plugins, db handle + login check, session/CSRF, probes, routes
  errors.ts                error envelope + Fastify error/not-found handlers
  readiness.ts             probes (fake-able): db via app.db under withPublicScope, optional Redis,
                           plus the static storage description (driver, durable)
  storage.ts               env -> createStorage(options); app.storage; the 503 when unconfigured
  version.ts               service name/version from package.json
  lib/passwords.ts         scrypt hash/verify, DUMMY_HASH
  lib/dto.ts               row -> DTO mappers and the zod response schemas (never object_key)
  plugins/session.ts       vc_session cookie: token/hash, request.user, issue/clear, requireUser
  plugins/csrf.ts          CSRF guard for cookie-carrying mutations (decision matrix in header)
  plugins/raw-body.ts      Buffer content-type parser for webhook scopes (request.rawBody)
  routes/health.ts         GET /health, GET /ready
  routes/v1/index.ts       /v1 plugin: meta, auth, stores, products, assets, public catalogue,
                           the dev upload sink (non-durable drivers only), webhooks scope
  routes/v1/meta.ts        GET /v1/meta
  routes/v1/auth.ts        register / login / logout / me
  routes/v1/stores.ts      stores CRUD + public slug lookup
  routes/v1/products.ts    product CRUD under a store scope
  routes/v1/assets.ts      upload intent / complete (verify + quarantine) / list / delete
  routes/v1/uploads.ts     PUT /v1/uploads/:token - development upload sink, own parser scope
  routes/v1/public-catalog.ts  published-only catalogue and the cart quote
  routes/v1/webhooks.ts    /v1/webhooks scope, WEBHOOK_RATE_LIMIT policy, M3 handler checklist
  test-env.ts              test helpers: testEnv (ApiEnv from .env.example), okProbes, stubDb
routes.md                  live routes + M1-M5 contract
```

## Follow-ups (not M2)

- Rate-limit counters are per process / per Vercel function instance (ADR-0010, THREAT_MODEL T34);
  a shared store needs Redis.
- The `{assetId}` segment of an object key is a fresh server-generated UUID, not
  `product_assets.id`: the key must be fixed before the insert and `NewPendingAssetInput` has no
  `id` field. Both are random and server-derived, so the key stays collision-free across tenants, but
  letting the repository accept an explicit id would make the two coincide and simplify debugging.
- Uploads are capped at 1 MiB locally and in CI (the sink goes through the ADR-0010 bridge) while
  production allows 50 MiB; revisit if the bridge ever gains streaming.
- No malware scanning, no orphan-object sweep for expired `pending` rows or deleted stores, and no
  per-merchant storage quota (all M6, ADR-0012 follow-ups).
- Email verification, password reset and session listing (M4).
- M3: webhook handlers and the `Idempotency-Key` plugin; M6: OpenAPI document via
  `@fastify/swagger` (already a dependency).
