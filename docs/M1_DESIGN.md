# M1 design: multi-tenancy, built-in accounts, API on Vercel functions

Status: working design for milestone M1 (plan §8). Decisions that change earlier ADRs are recorded in
ADR-0010 (API hosting) and ADR-0011 (identity provider); this document is the implementation contract
shared by the packages and will be folded into `docs/M1_REPORT.md` when the gate closes.

M1 acceptance gate (plan §8): **two merchant accounts cannot access each other's data; a draft store is
hidden; a published store is accessible.**

Owner decisions taken on 2026-12-12 (chat):

1. Start M1 now.
2. The HTTP API runs as Vercel serverless functions inside the existing Next.js project (free tier only)
   instead of the plan's Fastify-on-Docker host. ADR-0010.
3. Postgres is a Neon project supplied by the owner (pooled endpoint for the app, direct endpoint for
   migrations). Migrations 0000-0004 were applied on 2026-12-12 and a dedicated non-owner login
   `veilcommerce_api` (granted `veilcommerce_app` only) was created and verified. RUNBOOK §10.2.
4. Identity provider: the owner's dialog was dismissed before an answer arrived; the recommended option,
   **built-in email + password accounts stored in Postgres**, is implemented and recorded as ADR-0011
   (Proposed). Supabase Auth can replace the credential store later because authorisation never depended
   on it (ADR-0006 "Supabase Auth is identity only").
5. When M1 is done, push it as roughly 70 granular commits (same procedure as the M0 push).

Everything below is normative for the M1 implementation. "MUST" is literal.

---

## 1. Topology (ADR-0010)

- `apps/api` stays the single source of truth for the HTTP API: `buildServer()` (Fastify 5) with the
  zod validator, error envelope `{ error: { code, message, requestId, details? } }`, helmet, CORS pinned
  to `APP_BASE_URL`, rate limits, `/health`, `/ready`, `/v1/*`.
- `apps/web/app/api/[[...path]]/route.ts` (Node runtime, `force-dynamic`) hosts that same Fastify
  instance on Vercel: one module-level cached `buildServer()` promise per function instance; each Web
  `Request` is forwarded with `app.inject()` (method, path without the `/api` prefix, query, headers,
  raw body as a Buffer) and the reply is converted back to a `Response` (status, headers, `set-cookie`
  appended per value, `rawPayload`). Verified by the 2026-12-12 spike: byte-identical bodies, raw body
  preserved, Vercel-style build passes with no `.env` and no Compact compiler.
- Server components and server actions in `apps/web` call the API **in-process** through the same cached
  instance (`lib/api/server.ts` → `inject`), never over HTTP to their own deployment URL (preview
  deployments sit behind Vercel Authentication; self-fetch would hit the wall). They forward the incoming
  `cookie`, `origin` and `sec-fetch-site` headers (fallback `Origin = APP_BASE_URL` only when the browser
  sent neither), pass the trusted client IP as `remoteAddress` (next bullet) and apply `set-cookie` from
  the reply to Next's `cookies()`.
- Client IP: the route handler and `apiCall` pass `remoteAddress` to `inject` when `VERCEL === '1'`,
  taken from Vercel's platform-set `x-forwarded-for` (first entry) / `x-real-ip`; self-hosted, only when
  `TRUST_PROXY` names the proxy. Otherwise no address is passed and the Fastify `TRUST_PROXY` policy
  stands (THREAT_MODEL T16/T19), which on the UI path means one shared rate-limit bucket. The handler
  MUST strip any incoming `x-veil-*` internal headers (none are used in M1; the rule is pre-emptive).
- Rate limiting is per function instance on Vercel (in-memory store). Accepted for M1 and written in
  ADR-0010; a shared store needs Redis, which the free topology does not have. Auth routes get a tighter
  limit (10/min per IP for register and login).
- `apps/worker`, `apps/privacy-issuer`, the Hushh settlement watcher and anything that proves, submits or
  polls stay persistent processes (Docker, `pnpm dev`). They are NOT deployed in M1. Vercel Hobby cron
  (once a day) is not a substitute; ADR-0006's rule "no proof generation or chain submission inside a
  serverless handler" stands.
- Node runtime: Vercel project pinned to **22.x** (matches `.node-version` and CI). Local dev on 26 is
  tolerated as before.
- `next.config.ts`: `transpilePackages` gains `@veilcommerce/api` and `@veilcommerce/db`;
  `outputFileTracingIncludes: { '/api/**': ['../api/package.json'] }` (the version module reads it at
  runtime). No `serverExternalPackages` were needed (Turbopack bundles fastify, pino, postgres).
- Header merge: Next's `headers()` from `lib/security-headers.ts` overrides same-named headers that
  Fastify's helmet emits on `/api/*` (X-Frame-Options DENY wins, HSTS 2 years wins). Acceptable; the
  route handler does not try to undo it. CSP is report-only, unchanged.

## 2. Environment (packages/config)

A narrower **API env** is introduced next to the existing full server schema, because the full schema
requires Redis, R2, email, Midnight node and issuer settings the HTTP API does not use in M1 and the
Vercel function would fail at cold start.

`apiEnvSchema` / `loadApiEnv(source = process.env)`:

| Variable                                        | Rule                                                                                                |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                      | `development` \| `test` \| `production`, default `development`                                      |
| `APP_ENV`                                       | `local` \| `sandbox` \| `production`, default `local`                                               |
| `LOG_LEVEL`                                     | pino level, default `info`                                                                          |
| `APP_BASE_URL`                                  | required absolute http(s) URL; CORS origin; cookie `Secure` is forced when it is https              |
| `DATABASE_URL`                                  | required `postgres(ql)://` URL                                                                      |
| `TRUST_PROXY`                                   | boolean, default `false` (unchanged semantics)                                                      |
| `REDIS_URL`                                     | optional; when absent `/ready` reports `redis: "not-configured"` and the Redis probe is skipped     |
| `SESSION_TTL_HOURS`                             | integer 1..720, default 720 (30 days)                                                               |
| `MIDNIGHT_NETWORK_ID`, `HUSHH_NETWORK`          | same rules as today (defaults `undeployed`; any value containing `mainnet` refused unconditionally) |
| `PAYMENT_PROVIDER`, `ALLOW_PRODUCTION_PAYMENTS` | same money guard as today (`fake` refused in production, double opt-in for live)                    |

`apps/api/src/index.ts`, `server.ts` and `test-env.ts` switch to `loadApiEnv`. `apps/worker` and
`apps/privacy-issuer` keep `loadServerEnv`. `redactApiEnv` mirrors `redactServerEnv`. `DATABASE_URL`
stays in `SERVER_ONLY_KEYS`.

Public env (`publicEnvSchema`): `NEXT_PUBLIC_API_BASE_URL` becomes optional; when absent the web app uses
the same-origin path `/api`. `NEXT_PUBLIC_SUPABASE_*` stay optional (ADR-0011 removes the "M1 must make
them required" note; they are reserved for a future Supabase provider). The env-less Vercel build MUST
keep working; at runtime the Vercel project receives `DATABASE_URL` (the `veilcommerce_api` pooled URL)
and nothing else is required.

## 3. Database (packages/db), migration `0005_accounts_sessions`

Hand-written migration (`drizzle-kit generate --custom --name accounts_sessions` plus the generated DDL
for new columns/tables; never edit 0000-0004).

### 3.1 Schema changes

- `users.auth_user_id`: keep the column (NOT NULL, unique). New meaning: "identity-provider subject";
  for built-in accounts it is a random UUID generated at registration. `COMMENT ON COLUMN` updated.
- New table `user_credentials`:
  `user_id uuid PK FK users(id) ON DELETE CASCADE`, `password_hash text NOT NULL` (format
  `scrypt$<N>$<r>$<p>$<salt_b64>$<hash_b64>`, 32-byte salt, 32-byte key, N=32768 r=8 p=1),
  `password_changed_at timestamptz NOT NULL DEFAULT now()`, `created_at`, `updated_at`.
- New table `sessions`:
  `id uuid PK`, `user_id uuid FK users(id) ON DELETE CASCADE`, `token_hash text NOT NULL UNIQUE`
  (hex SHA-256 of the 32-byte random token; the raw token is only ever in the cookie),
  `created_at`, `expires_at timestamptz NOT NULL`, `last_seen_at timestamptz NOT NULL DEFAULT now()`,
  `revoked_at timestamptz NULL`, `user_agent text NULL` (truncated to 256 by the app). Index on
  `user_id`.
- `stores`: new nullable columns `description text` (<= 500 chars, app-validated) and
  `support_email text` (`emailSchema`). `theme_json` keeps sanitised tokens only; M1 token set is
  `{ accentColor?: '#rrggbb' }` (`storeThemeSchema` in `@veilcommerce/shared`).

### 3.2 RLS for the new tables (role `veilcommerce_app`)

- `user_credentials_self`: `FOR ALL USING (user_id = veilcommerce_current_user_id()) WITH CHECK (same)`.
- `sessions_self`: `FOR ALL USING (user_id = veilcommerce_current_user_id()) WITH CHECK (same)`.
- Both tables `ENABLE ROW LEVEL SECURITY`; grants come from 0001's default privileges.

### 3.3 SECURITY DEFINER lookups (so request handling never needs the service role)

- `veilcommerce_login_lookup(p_email text) RETURNS TABLE (user_id uuid, password_hash text)`:
  `users JOIN user_credentials` where `email = lower(p_email)` and `deleted_at IS NULL`. STABLE,
  SECURITY DEFINER, `SET search_path = public, pg_temp` (temp schema last so a caller cannot shadow
  `users`, `sessions` or `now()`), EXECUTE granted to `veilcommerce_app`.
- `veilcommerce_session_user_id(p_token_hash text) RETURNS uuid`: `user_id` of the session with that
  hash where `revoked_at IS NULL AND expires_at > now()` and the user is not deleted; as a side effect
  updates `last_seen_at` when it is older than 5 minutes. VOLATILE, SECURITY DEFINER, same grants.
- Both functions are the only identity paths that run without a user scope; they are reviewed call
  sites listed in `packages/db/README.md` next to the service-role list.

### 3.4 Repositories (all take a scope; `storeId`/`userId` only from server context)

`packages/db/src/repositories/`:

- `accounts.ts`
  - `registerAccount(userScope, { userId, email, passwordHash, orgName })` → inserts `users`
    (id = pre-generated `userId` that the caller already used for `withUserScope`), `user_credentials`,
    `organizations` (owner_id = userId), `memberships` (role `owner`), all in the scope transaction.
    Unique violation on `users_email_unique` surfaces as `AppError('CONFLICT', { details: { field: 'email' } })`.
  - `lookupLogin(publicScope, email)` → `{ userId, passwordHash } | null` via the SECURITY DEFINER fn.
  - `getUser(userScope)` → `{ id, email, createdAt }` of the scoped user.
- `sessions.ts`
  - `createSession(userScope, { tokenHash, expiresAt, userAgent })` → `{ id }`.
  - `resolveSession(publicScope, tokenHash)` → `userId | null` via the SECURITY DEFINER fn.
  - `revokeSession(userScope, tokenHash)`; `revokeAllSessions(userScope)`.
- `organizations.ts`
  - `listForUser(userScope)` → `[{ id, name, role, isOwner }]` (joins memberships explicitly).
  - `managerRole(userScope, orgId)` → `'owner' | 'admin' | null` (owner_id or membership role).
- `stores.ts` (extend; fix the stale "any member can insert" header comment)
  - `create(userScope, { orgId, slug, name, currency })` (caller has verified manager role; RLS
    `stores_org_manager_insert` is the backstop). Unique violation on slug →
    `AppError('CONFLICT', { details: { field: 'slug' } })`.
  - `getForUser(userScope, storeId)` → store row with `role` | null (hidden rows are simply null).
  - `listForUser(userScope)` (exists) → add `role`.
  - `update(userScope, storeId, patch)` → name, description, supportEmail, themeJson, slug (only while
    `published_at IS NULL`, i.e. until the store has been published for the first time), status
    (transition table in §4.2) with `published_at` set on the first transition to `published`.
  - `findPublishedBySlug(publicScope, slug)` (exists) → add description/supportEmail/theme to the
    projection; never returns org_id.
- `client.ts`: `assertRestrictedLogin(handle, { appEnv })` — queries `pg_roles` for
  `rolsuper`/`rolbypassrls` of `current_user`, `pg_tables` for tables in `public` whose owner is
  `current_user` or a role it inherits (`pg_has_role`), and membership in any superuser/BYPASSRLS
  role; when `appEnv !== 'local'` and any is true, throws
  `Error('DATABASE_URL login must not be superuser, BYPASSRLS or table owner outside APP_ENV=local')`;
  when local, logs a warning through the provided logger. Called by `buildServer` before `/ready` goes
  green and by the worker/issuer on start (they keep the owner URL locally).
- `scripts/provision-login-roles.ts` (package script `db:provision-roles`): idempotently creates
  `veilcommerce_api` (LOGIN NOINHERIT, granted `veilcommerce_app`) and `veilcommerce_worker` (LOGIN
  NOINHERIT, granted `veilcommerce_service`) with passwords from `VEIL_API_DB_PASSWORD` /
  `VEIL_WORKER_DB_PASSWORD` env vars, prints the resulting URLs with the password redacted. Replaces the
  one-off script used on 2026-12-12.

### 3.5 Tests to update / add (`db.integration.test.ts`, `index.test.ts`)

- `applied` 5 → 6; `TABLE_NAMES` 16 → 18 (`user_credentials`, `sessions` are IDENTITY_TABLES); policy
  lists for the two new tables; `stores` policy list unchanged.
- New cases: full registration under `withUserScope` with a pre-generated id succeeds (users,
  credentials, org, owner membership, session) and the same under a _different_ user id fails (42501);
  `veilcommerce_login_lookup` and `veilcommerce_session_user_id` work from `withPublicScope` and return
  null for revoked/expired sessions; a plain `member` cannot create/update a store (42501) while
  `admin`/owner can; `description`/`support_email` round-trip; `assertRestrictedLogin` throws for the
  superuser when `appEnv = 'sandbox'` and passes for `appEnv = 'local'`.

## 4. API contract (apps/api, `/v1`, added before the freeze)

All request bodies are zod schemas exported from `@veilcommerce/shared` (`schemas/accounts.ts`,
`schemas/stores.ts`) so the web forms reuse them. Responses are plain JSON DTOs; dates ISO-8601 UTC.

### 4.1 Session cookie and CSRF

- Cookie `vc_session=<token>`; `HttpOnly; Path=/; SameSite=Lax; Max-Age=<SESSION_TTL>`; `Secure` when
  `APP_BASE_URL` is https **or** `APP_ENV !== 'local'`. Set by register/login, cleared (Max-Age=0) by
  logout.
- Authentication plugin (`plugins/session.ts`): on every request, if the cookie is present, hash it and
  resolve the user through `resolveSession` under `withPublicScope`; decorate `request.user =
{ id }` or `null`. Never trusts a user id from headers or body.
- CSRF guard (`plugins/csrf.ts`): for `POST/PUT/PATCH/DELETE` requests that carry the session cookie,
  require `Sec-Fetch-Site` ∈ {`same-origin`, `none`} **or** an `Origin` header whose origin equals
  `APP_BASE_URL`'s origin (fallback: `Referer` origin). Otherwise 403 `FORBIDDEN`
  `details.reason = 'csrf'`. Requests without the cookie (register/login) carry no ambient authority
  and are rate limited; they are nevertheless refused when `Sec-Fetch-Site` is present and not
  `same-origin`/`none`, or when an `Origin` header differs from `APP_BASE_URL` (login-CSRF from a
  browser). A cookie-less request with neither header (non-browser client) is allowed. Server actions
  are additionally protected by Next's own Origin/Host check and by `SameSite=Lax`; the in-process
  caller forwards the browser's `origin` / `sec-fetch-site` so this guard judges the real request.
- `requireUser(request)` → 401 `UNAUTHENTICATED` when `request.user` is null.

### 4.2 Routes

| Method | Path                      | Auth   | Body / params                                                                                                                                                              | Success                                                              | Errors                                                                                                                                                                                                             |
| ------ | ------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| POST   | `/v1/auth/register`       | none   | `{ email, password (10..256), orgName? (1..120, default from email local part) }`                                                                                          | 201 `{ user: { id, email }, org: { id, name } }` + cookie            | 400 VALIDATION_FAILED; 409 CONFLICT `{field:'email'}`; 429                                                                                                                                                         |
| POST   | `/v1/auth/login`          | none   | `{ email, password }`                                                                                                                                                      | 200 `{ user }` + cookie                                              | 401 UNAUTHENTICATED (same message for unknown email and wrong password; dummy scrypt run); 429                                                                                                                     |
| POST   | `/v1/auth/logout`         | cookie | none                                                                                                                                                                       | 204 + cleared cookie                                                 | 401                                                                                                                                                                                                                |
| GET    | `/v1/auth/me`             | cookie | none                                                                                                                                                                       | 200 `{ user: { id, email, createdAt }, orgs: [{ id, name, role }] }` | 401                                                                                                                                                                                                                |
| GET    | `/v1/stores`              | cookie | none                                                                                                                                                                       | 200 `{ items: StoreDto[] }` (role per item)                          | 401                                                                                                                                                                                                                |
| POST   | `/v1/stores`              | cookie | `{ name (1..120), slug (storeSlugSchema), currency? (ISO-4217, default 'USD'), orgId? }`                                                                                   | 201 `StoreDto`                                                       | 400 (also VALIDATION_FAILED with `issues[0].path = '/orgId'` when `orgId` is omitted and the caller owns no organisation); 403 FORBIDDEN (not a manager of `orgId`); 404 (orgId not visible); 409 `{field:'slug'}` |
| GET    | `/v1/stores/:id`          | cookie |                                                                                                                                                                            | 200 `StoreDto`                                                       | 401; 404 NOT_FOUND (also for other tenants' stores: RLS hides them, no existence leak)                                                                                                                             |
| PATCH  | `/v1/stores/:id`          | cookie | `{ name?, description? (<=500), supportEmail? (email or null), themeJson? ({accentColor?}), slug? (until first publish), status? ('draft' \| 'published' \| 'archived') }` | 200 `StoreDto`                                                       | 400; 401; 403 FORBIDDEN (member role); 404; 409 INVALID_STATE_TRANSITION (slug change after first publish, or a status transition outside the table below); 409 CONFLICT slug                                      |
| GET    | `/v1/public/stores/:slug` | none   |                                                                                                                                                                            | 200 `PublicStoreDto`                                                 | 404 for missing, draft and archived alike                                                                                                                                                                          |

`StoreDto = { id, orgId, slug, name, status, currency, description, supportEmail, themeJson, publishedAt, createdAt, updatedAt, role }`.
`PublicStoreDto = { slug, name, description, currency, themeJson, supportEmail }` (no ids, no org).

**Slug rule.** The slug is editable until the store is published for the first time
(`published_at IS NULL`); after that it is fixed, even if the store is later unpublished or
archived (a public URL that once existed must not be reassigned). A change attempt afterwards is
`409 INVALID_STATE_TRANSITION` with `details.field = 'slug'`.

**Status transitions** (anything else is `409 INVALID_STATE_TRANSITION`; `POST /v1/stores` always
creates a `draft`):

| From        | To                      |
| ----------- | ----------------------- |
| `draft`     | `published`, `archived` |
| `published` | `draft`, `archived`     |
| `archived`  | `draft`                 |

`published_at` is set on the first transition to `published` and never rewritten.

Rate limits: register and login 10 requests/min per IP (`config.rateLimit` per route); everything else
the global 120/min. Password hashing: `node:crypto` scrypt (parameters in §3.1), constant-time compare
with `timingSafeEqual`; a login for an unknown email still runs one scrypt against a fixed dummy hash.

Fastify wiring: `buildServer({ env: ApiEnv, db?: DbHandle, probes?, prettyLogs? })` creates the
`DbHandle` from `env.DATABASE_URL` when none is given (pool `max: 3` on Vercel, 5 elsewhere), runs
`assertRestrictedLogin` once at startup, registers `@fastify/cookie` (new dependency, exact pin),
decorates `app.db`, and closes the pool in `onClose`. `/ready` probes the DB through the shared handle
(`select 1` under `withPublicScope`) and Redis only when configured.

### 4.3 Tests (apps/api)

- Unit (inject, stubbed db where possible): envelope shapes, CSRF guard matrix (same-origin, cross-site
  origin, missing headers, no cookie), cookie attributes, rate-limit on login.
- Integration (real Postgres, like `readiness.test.ts`): register A and B; A creates store `alpha`
  (draft) and `beta` (published); B cannot GET/PATCH `alpha` or `beta` by id (404); B cannot create a
  store in A's org (404/403); `GET /v1/public/stores/alpha` → 404 while draft; after A publishes → 200
  without org id; archived → 404 again; member-role user (seeded through the repository) gets 403 on
  PATCH; slug collision → 409; reserved slug → 400; login with wrong password → 401 identical body to
  unknown email; logout invalidates the cookie; `assertRestrictedLogin` behaviour.

## 5. Web app (apps/web)

### 5.1 Infrastructure

- `app/api/[[...path]]/route.ts`: the spike handler, hardened: no placeholder env (uses `loadApiEnv`),
  trusted IP only on Vercel, `maxDuration = 30`, strips internal headers, `HEAD` handled. Two answers
  come from the handler itself, before Fastify: `GET`/`HEAD /api/health` is static (liveness of the
  function without Postgres; `/api/ready` remains the dependency check and needs the database), and a
  request with `content-length` above 1 MiB is refused with `413` before the body is read.
- `lib/api/server.ts`: `apiCall(path, { method, body, headers })` for server components and actions:
  injects into the cached Fastify instance with the incoming `cookie`, `origin` and `sec-fetch-site`
  headers (fallback `Origin = APP_BASE_URL` when the browser sent neither) and the trusted client IP
  as `remoteAddress` (Vercel platform header; self-hosted only with `TRUST_PROXY`); returns
  `{ ok: true, status, data, setCookies } | { ok: false, status, error: { code, message, requestId, details? }, setCookies }`
  (the envelope's `error` member, or a synthesised `INTERNAL`/`UPSTREAM_UNAVAILABLE` one when the API
  did not answer with an envelope); helper `applySetCookies(setCookies)` writes them with Next
  `cookies()` (parsing `Max-Age`, `Path`, `HttpOnly`, `Secure`, `SameSite`). Never used from client
  components.
- `lib/api/client.ts`: the public base path for browser calls (`NEXT_PUBLIC_API_BASE_URL ?? '/api'`);
  M1 pages do not call the API from the browser, but the helper exists for M2.
- `lib/session.ts`: `getCurrentUser()` (server-only) → `apiCall('/v1/auth/me')` memoised per request
  with React `cache`; `requireUser()` → redirect to `/login?next=<path>` when 401 (only same-origin
  relative `next` values are honoured).
- `proxy.ts` is NOT introduced (no token refresh needed for opaque server sessions).

### 5.2 Routes and pages

| Route                                        | Behaviour                                                                                                                                                                                                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/register`                                  | Form (email, password, organisation name) → server action → `POST /v1/auth/register` → redirect `/dashboard`. Shows field errors from `details.issues`; 409 → "An account with this email already exists".                                           |
| `/login`                                     | Form (email, password) → server action → `POST /v1/auth/login` → redirect to `next` or `/dashboard`.                                                                                                                                                 |
| `/logout`                                    | POST-only server action (button in the merchant layout) → `POST /v1/auth/logout` → redirect `/`.                                                                                                                                                     |
| `/dashboard` (layout `dashboard/layout.tsx`) | Requires session. Merchant shell: header with org/user email, nav (Stores, New store), sign-out button; `pending` removed from nav links.                                                                                                            |
| `/dashboard`                                 | Store list (`GET /v1/stores`): name, slug, status pill (`draft`/`published`/`archived`), currency, links to settings and (if published) `/s/<slug>`. Empty state → create.                                                                           |
| `/dashboard/stores/new`                      | Form: name, slug (pre-filled from name with `slugify` on the client via a tiny client component; server validates), currency (native `<select>` with a short list). On 409 slug → field error. Redirect to settings on success.                      |
| `/dashboard/[storeId]/settings`              | Edit name, description, support email, accent colour; Publish / Unpublish / Archive buttons (separate actions, confirmation text); shows public URL and a `rel=canonical` hint; 404 when the store is not visible to the user.                       |
| `/s/[slug]`                                  | Public storefront shell: name, description, accent colour, support contact, badge "Catalogue arrives in M2", `<link rel="canonical">` to `${APP_BASE_URL}/s/<slug>`. Draft/archived/missing → `notFound()`. Rendered dynamically (no caching) in M1. |
| `/admin`                                     | Stays a placeholder, now labelled "arrives in M4" (no admin role in M1; plan §8 puts the operator view in M4).                                                                                                                                       |

Copy rules (lib/site.ts) unchanged: payments settle with the merchant's provider; Midnight carries
entitlements only; never claim anonymity.

### 5.3 UI primitives

Use existing `@veilcommerce/ui` components. Add to `packages/ui` only: `Select` (native `<select>`
styled like `Input`) and `FieldError`/`FormField` helpers (label + input + error text, `aria-describedby`).
Each with a `.test.tsx`. No Radix.

### 5.4 Tests to update / add

- `lib/milestones.ts`: add status `done`; M0 → `done`, M1 → `in-progress`; `milestones.test.ts`
  updated; landing badge text "M1 in progress".
- `lib/site.ts`: drop `pending` from `/dashboard`, `/login`, `/register`; widen the type to
  `Milestone` ids; `site.test.ts` updated.
- `e2e/smoke.spec.ts`: placeholders assertion now only for `/admin`; new `e2e/m1-tenancy.spec.ts`:
  register A → create + publish store → `/s/<slug>` 200; register B (new context) → `/dashboard` shows
  no stores, direct visit to A's settings URL → 404, `/s/<draft-slug>` 404. Needs Postgres; the
  Playwright CI job must start the compose Postgres service (same as the checks job) and run
  `pnpm db:migrate` first.
- Unit tests for `lib/api/server.ts` (set-cookie parsing, header forwarding) and for the route handler's
  request conversion helpers (`lib/api/bridge.ts`: path/query mapping, body methods, trusted IP rule).
- `lib/vercel-env.test.ts`: unchanged behaviour; `lib/public-env.test.ts`: `NEXT_PUBLIC_API_BASE_URL`
  optional.

## 6. Docs and operations

- ADR-0010 "Serve the HTTP API as Vercel functions inside apps/web" (Proposed), ADR-0011 "Built-in
  accounts and server-side sessions instead of Supabase Auth for the pilot" (Proposed). ADR-0006 status
  line gains "Deployment topology superseded by ADR-0010; identity provider superseded by ADR-0011".
  `docs/README.md` ADR table extended.
- THREAT_MODEL: T1 connection-role check implemented; T15 CSRF implemented (describe the rule); new
  rows: T32 credential storage (scrypt parameters, no pepper yet), T33 email enumeration on register
  until email verification exists (M4), T34 per-instance rate limits on Vercel; trust-boundary diagram
  updated (apps/web hosts the API; worker/issuer remain persistent processes).
- RUNBOOK: §10.1 rewritten (Vercel project now needs `DATABASE_URL`; Node 22.x; what is and is not
  deployed), new §10.2 "Neon Postgres" (direct vs pooled URL, `pnpm db:migrate` with the direct owner
  URL, `pnpm db:provision-roles`, which URL goes where, rotation note because the owner URL was pasted
  in chat), §11 untouched.
- `apps/api/routes.md` and README, `apps/web/README.md`, `packages/db/README.md`, `.env.example`
  (API env table, `SESSION_TTL_HOURS`, note that `DATABASE_URL` for deployments is the restricted login),
  root `README.md` milestone table (M1 in progress → done when the gate closes).
- `docs/M1_REPORT.md`: what was delivered, verification log, gate evidence, open items, owner decisions.
- Vercel: `DATABASE_URL` added to the project (production + preview) from the gitignored `.env`
  (`DATABASE_URL_NEON_API`), Node 22.x, redeploy, live check: register, create, publish, public page,
  second account isolation, `/api/health`, `/api/ready`.

## 7. Out of scope for M1 (explicitly)

Products, uploads, cart, checkout, payments, email verification, password reset, invitations/roster UI
(the `member`/`admin` roles are enforced, not surfaced), audit rows for store events (logged via pino
in M1, `audit_events` rows in M2), custom domains, admin role, Supabase provider.

## 8. Deviations recorded during implementation

Where the code departs from the sections above, the code is right and the earlier wording was
adjusted in place; this list exists so the M1 report and reviewers can find each change quickly.

- **`apiCall` return shape** (§5.1): `{ ok, status, data | error, setCookies }` instead of
  `{ status, json, setCookies }`, so callers branch on `ok` and get the envelope's `error` member
  typed rather than re-parsing JSON.
- **`requireUser` deep-link limitation** (§5.1): the redirect to `/login?next=<path>` honours only
  same-origin relative paths that pass `safeNextPath`; a server component cannot read its own URL
  reliably, so pages pass their known path explicitly and anything else falls back to `/dashboard`.
- **Canonical storefront URL** (§5.2): built from `NEXT_PUBLIC_APP_BASE_URL` (`publicStoreUrl` in
  `lib/stores/routes.ts`), not the API's `APP_BASE_URL`; on Vercel both derive from the deployment
  URL (`lib/vercel-env.ts`), and a custom hostname must set both.
- **Merchant shell** (§5.2): the header shows the signed-in email only, not the organisation name
  (one owner organisation per account in M1; the roster UI is out of scope).
- **`POST /v1/stores` without `orgId`** (§4.2): a caller who owns no organisation gets
  `400 VALIDATION_FAILED` with `issues[0].path = '/orgId'` instead of a silent default.
- **Slug rule** (§3.4, §4.2): editable until `published_at IS NULL` is false, i.e. until the first
  publish, rather than "only while `status = 'draft'`"; an unpublished store keeps its slug.
- **Status transitions** (§4.2): explicit table (`draft→published|archived`,
  `published→draft|archived`, `archived→draft`); other transitions are `409 INVALID_STATE_TRANSITION`.
- **Bridge** (§1, §5.1): static `GET`/`HEAD /api/health` and the 1 MiB `413` pre-check; in-process
  calls forward `origin` / `sec-fetch-site` and the trusted client IP, so rate limits on the UI
  path are per client IP on Vercel.
- **CSRF** (§4.1): cookie-less unsafe requests are refused when the browser headers say cross-site;
  the pure "exempt" rule was too loose for login-CSRF.
- **`assertRestrictedLogin`** (§3.4): also refuses inherited table ownership (`pg_has_role`) and
  membership in a superuser/BYPASSRLS role.
- **SECURITY DEFINER functions** (§3.3): `SET search_path = public, pg_temp`.
- **`.env.example`** (§6): documents the API env with comments per variable instead of a table; the
  table lives in §2 of this document.
