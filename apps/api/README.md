# @veilcommerce/api

Fastify 5 REST API and webhook ingress for VeilCommerce. **Milestone M1**: built-in accounts with
server-side sessions, tenant-scoped store management and the public storefront lookup, on top of the
M0 production-shaped skeleton. See [routes.md](./routes.md) for what exists today versus the M1-M5
contract and `docs/M1_DESIGN.md` §4 for the normative contract of the M1 routes.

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
  `secret`/`password`/`token`/`apiKey` field. Auth events are logged at `info` with user / org /
  store ids only, never e-mail addresses or tokens. `pino-pretty` only when `NODE_ENV!=production`
  and stdout is a TTY. Pass `logger` to reuse an existing pino instance (the Vercel bridge may).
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

## Routes (M1)

| Method | Path                      | Auth   | Success                                                |
| ------ | ------------------------- | ------ | ------------------------------------------------------ |
| GET    | `/health`                 | none   | liveness                                               |
| GET    | `/ready`                  | none   | Postgres via `app.db`; Redis only when `REDIS_URL` set |
| GET    | `/v1/meta`                | none   | build / environment / simulation flag                  |
| POST   | `/v1/auth/register`       | none   | 201 `{ user, org }` + cookie                           |
| POST   | `/v1/auth/login`          | none   | 200 `{ user }` + cookie                                |
| POST   | `/v1/auth/logout`         | cookie | 204 + cleared cookie (session row revoked)             |
| GET    | `/v1/auth/me`             | cookie | 200 `{ user, orgs }`                                   |
| GET    | `/v1/stores`              | cookie | 200 `{ items: StoreDto[] }`                            |
| POST   | `/v1/stores`              | cookie | 201 `StoreDto`                                         |
| GET    | `/v1/stores/:id`          | cookie | 200 `StoreDto`; 404 for anything not visible           |
| PATCH  | `/v1/stores/:id`          | cookie | 200 `StoreDto`                                         |
| GET    | `/v1/public/stores/:slug` | none   | 200 `PublicStoreDto`; 404 for missing/draft/archived   |

Bodies, error codes and DTO shapes: [routes.md](./routes.md). Without `REDIS_URL` the readiness
report has `checks.redis: "not-configured"` and stays `ok`.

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
pnpm db:migrate                                     # drizzle/0000-0005
pnpm --filter @veilcommerce/api dev                 # tsx watch, port API_PORT (4000)
curl -s localhost:4000/health
curl -s localhost:4000/ready | jq
curl -s -c jar -H 'content-type: application/json' \
  -d '{"email":"me@example.com","password":"correct horse battery staple"}' \
  localhost:4000/v1/auth/register
curl -s -b jar -H 'Origin: http://localhost:3000' -H 'content-type: application/json' \
  -d '{"name":"My shop","slug":"my-shop"}' localhost:4000/v1/stores
```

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
  envelopes; CORS; the CSRF guard wired into the server (403 before the session lookup).
- `src/plugins/csrf.test.ts` (unit): the full decision matrix from the file header, plus the hook on
  a bare Fastify instance.
- `src/plugins/session.test.ts` (unit): token shape and hashing; `Set-Cookie` attributes for
  issue (secure / local) and clear (`Max-Age=0`).
- `src/lib/passwords.test.ts` (unit): format and parameters, verify / refuse, malformed stored
  hashes return false, `DUMMY_HASH` never verifies.
- `src/plugins/raw-body.test.ts`: raw bytes preserved only inside the webhook scope.
- `src/readiness.test.ts`: probe timeouts, error sanitisation, under-pressure degradation,
  `not-configured`, and an **integration** check of the real Postgres (through a `DbHandle`) and
  Redis probes.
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
  create; `GET /v1/public/stores/:slug` 404 while draft, 200 without ids once published, 404 when
  archived (same body as missing); `/ready` through the shared handle; `buildServer` rejects the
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
  readiness.ts             probes (fake-able): db via app.db under withPublicScope, optional Redis
  version.ts               service name/version from package.json
  lib/passwords.ts         scrypt hash/verify, DUMMY_HASH
  lib/dto.ts               row -> DTO mappers and the zod response schemas
  plugins/session.ts       vc_session cookie: token/hash, request.user, issue/clear, requireUser
  plugins/csrf.ts          CSRF guard for cookie-carrying mutations (decision matrix in header)
  plugins/raw-body.ts      Buffer content-type parser for webhook scopes (request.rawBody)
  routes/health.ts         GET /health, GET /ready
  routes/v1/index.ts       /v1 plugin: meta + auth + stores + webhooks scope
  routes/v1/meta.ts        GET /v1/meta
  routes/v1/auth.ts        register / login / logout / me
  routes/v1/stores.ts      stores CRUD + public slug lookup
  routes/v1/webhooks.ts    /v1/webhooks scope, WEBHOOK_RATE_LIMIT policy, M3 handler checklist
  test-env.ts              test helpers: testEnv (ApiEnv from .env.example), okProbes, stubDb
routes.md                  live routes + M1-M5 contract
```

## Follow-ups (not M1)

- Rate-limit counters are per process / per Vercel function instance (ADR-0010, THREAT_MODEL T34);
  a shared store needs Redis.
- Email verification, password reset and session listing (M4); store events as `audit_events`
  rows (M2; logged via pino in M1).
- M3: webhook handlers and the `Idempotency-Key` plugin; M6: OpenAPI document via
  `@fastify/swagger` (already a dependency).
