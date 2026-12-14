# M1 report: multi-tenancy, accounts and the merchant surface

Date: 2026-12-14. Plan reference: `docs/BUILD_MVP_PLAN.md` §8 (M1 scope and gate), §13 (a report is
required before M2). The implementation contract is `docs/M1_DESIGN.md`; decisions that change earlier
ADRs are ADR-0010 (API hosting) and ADR-0011 (identity provider).

**M1 acceptance gate (plan §8): two merchant accounts cannot access each other's data; a draft store is
hidden; a published store is accessible.** §3 is the evidence.

Legend: **VERIFIED** = run on the development machine with the stated result. **NOT DONE** = stated
reason. Counts are copied from the tool output of the run named in each row.

## 1. What M1 delivered

| Area                   | State at M1                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts (ADR-0011)    | Built-in email + password accounts in PostgreSQL. scrypt (N=32768, r=8, p=1, 32-byte salt and key, stored as `scrypt$N$r$p$salt$hash`); a dummy hash runs for unknown emails so login timing does not leak account existence. Registration creates user, credentials, an owner organisation and a session in one transaction.                                                                   |
| Sessions               | Opaque 32-byte tokens, stored only as a SHA-256 hex digest in `sessions`. Cookie `vc_session`: HttpOnly, `Path=/`, `SameSite=Lax`, `Max-Age` from `SESSION_TTL_HOURS`, `Secure` whenever `APP_BASE_URL` is https or `APP_ENV` is not `local`.                                                                                                                                                   |
| Tenant isolation       | Unchanged RLS model from M0 (`veilcommerce_app` restricted role, `veilcommerce_service` BYPASSRLS, `withStoreScope` / `withUserScope` / `withPublicScope` / `withServiceScope`), now exercised by real request paths. Repositories filter explicitly; policies are permissive, never the only guard. Another tenant's store answers `404`, never `403`.                                         |
| Database               | Migration `0005_accounts_sessions.sql`: `user_credentials`, `sessions`, store `description` and `support_email`, their RLS policies, explicit grants, and two `SECURITY DEFINER` functions (`veilcommerce_login_lookup`, `veilcommerce_session_user_id`, `SET search_path = public, pg_temp`) so the restricted login never reads credential or session rows directly. 18 tables, 6 migrations. |
| API (`apps/api`)       | `POST /v1/auth/register`, `/login`, `/logout`, `GET /v1/auth/me` (10/min per IP on register and login); `GET /v1/stores`, `POST /v1/stores`, `GET` and `PATCH /v1/stores/:id`, `GET /v1/public/stores/:slug`. Cookie plugin, CSRF guard and session resolution as `onRequest` hooks. `apps/api/routes.md` is the contract.                                                                      |
| API hosting (ADR-0010) | The same Fastify instance runs inside the Next.js project as a Vercel function (`apps/web/app/api/[[...path]]/route.ts`). Server components and server actions call it in-process through `lib/api/server.ts`, never over HTTP to their own deployment URL.                                                                                                                                     |
| Web (`apps/web`)       | Register, login, logout; a signed-in dashboard listing the caller's stores with their role; create-store; store settings (branding, support email, accent colour) with publish, unpublish, archive and restore; the public storefront at `/s/[slug]` with a canonical URL and an honest "catalogue arrives in M2" note.                                                                         |
| Store lifecycle        | Status transitions are an explicit map: `draft → published \| archived`, `published → draft \| archived`, `archived → draft`. The slug is editable until the store is published for the first time and fixed afterwards, even if it is later unpublished, so existing links and the canonical URL keep working.                                                                                 |
| Deployment             | Vercel project `midnight-shopify` (Hobby, root directory `apps/web`, Node 22.x) and a Neon PostgreSQL database supplied by the owner. The deployment connects as the non-owner login `veilcommerce_api`. RUNBOOK §10.                                                                                                                                                                           |

Not in M1, deliberately (design §7): products, uploads, cart, checkout, payments, email verification,
password reset, the invitation and roster UI (the `member` and `admin` roles are enforced but not
surfaced), `audit_events` rows, custom domains, the admin role, and the Supabase provider. The worker,
the privacy issuer and anything that proves or submits on chain are **not deployed** (ADR-0006 and
ADR-0010: no proof generation inside a serverless handler).

## 2. Design deviations

Every place the code departs from `docs/M1_DESIGN.md` is listed in that document's §8 "Deviations
recorded during implementation" and the section text was corrected in place. The behavioural ones worth
repeating here: `apiCall` returns `{ ok, status, data | error, setCookies }`; `POST /v1/stores` by a
caller who owns no organisation answers `400 VALIDATION_FAILED` on `/orgId` rather than inventing a
default; the slug lock keys on `published_at`, not on `status`; `GET /api/health` is answered by the
Next route handler itself so liveness does not depend on PostgreSQL.

## 3. Acceptance gate evidence

The gate is asserted twice: once at the API level and once through the browser.

- `apps/api/src/v1.integration.test.ts` — a two-tenant suite against a live PostgreSQL. Two merchants
  register, each creates a store, and every cross-tenant read and write is attempted: listing returns
  only the caller's own stores, `GET /v1/stores/:id` of the other tenant's store answers `404`,
  `PATCH` of it answers `404`, a draft store answers `404` on the public route, and the same store
  answers `200` once published. A slug collision answers `409 CONFLICT` on `details.field = 'slug'`.
- `apps/web/e2e/m1-tenancy.spec.ts` — one serial Playwright test in two browser contexts. Merchant A
  registers and creates a store; the storefront 404s while it is a draft; A publishes it and the
  storefront renders; merchant B registers in a second context, sees an empty dashboard, and cannot
  reach A's store settings by URL.

## 4. Verification

Infrastructure: `docker compose -f infra/docker-compose.yml ps` → `postgres` and `redis` healthy on
127.0.0.1. The Neon database was used only for the deployment checks in §6; **no test suite was ever
pointed at it**.

| Command                                                                                   | Result                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm turbo run lint typecheck --filter='!./contracts/*'`                                 | VERIFIED: 33/33 tasks                                                                                                                                                                                                          |
| `pnpm turbo run test --filter='!./contracts/*' --concurrency=1`                           | VERIFIED: 21/21 tasks, **692 tests passed, 0 skipped**: config 44, shared 70, midnight 13, payments 3, db 27, commerce 7, ui 49, privacy-issuer 19, payments-hushh 214, worker 22, api 93, web 131                             |
| `pnpm format:check`                                                                       | VERIFIED: "All matched files use Prettier code style!"                                                                                                                                                                         |
| `pnpm test:e2e` (Playwright, production `next start`)                                     | VERIFIED: 13/13 passed in 27.1 s across 3 files — smoke 8 (incl. `/register`, `/login`, the `/dashboard` redirect and the `/admin` M4 placeholder), M1 tenancy 1 serial test, Hushh developer preview 4                        |
| Vercel-style `next build` (no repo `.env`, no `apps/web/.env.local`, no Compact compiler) | VERIFIED: compiled, 12 routes, all server-rendered on demand                                                                                                                                                                   |
| `assertRestrictedLogin` against the Neon deployment login                                 | VERIFIED: `{ user: 'veilcommerce_api', superuser: false, bypassRls: false, ownedTables: [], inheritedOwner: false, privilegedMemberships: [], restricted: true }` with `appEnv: 'sandbox'`, so a cold start cannot throw on it |

Two test suites are flaky **only under full parallel `turbo` load** on this machine and pass reliably on
their own or with `--concurrency=1`: `apps/privacy-issuer` (two route tests) and one raw-body test in
`apps/api`. They are slow-timer failures, not assertions about behaviour, and were not changed.

## 5. Security review and the fixes it produced

Three independent reviews were run against the finished implementation (a security pass, a tenancy pass
and a build/deployment pass). Everything they found was fixed before this report; the notable items:

| Finding                                                                                                                                                                                                                                                                              | Resolution                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Blocker.** In-process API calls injected without a `remoteAddress`, so every visitor on a function instance shared one rate-limit bucket: 120 anonymous page loads made `/dashboard`, `/login` and `/register` fail for everyone, and ten wrong passwords locked sign-in globally. | `apiCall` now passes the trusted client IP (Vercel's platform `x-forwarded-for`, or `x-forwarded-for` when `TRUST_PROXY` is set off-Vercel) as `remoteAddress`, so limits are per client IP. `getCurrentUser` reports a 429 or 503 as a named error instead of treating the visitor as signed out. |
| **Login CSRF.** A cookie-less cross-site form post to `/v1/auth/register` or `/login` was accepted, installing the attacker's session cookie in the victim's browser.                                                                                                                | The CSRF guard now refuses a cookie-less unsafe request when `Sec-Fetch-Site` says cross-site or when `Origin` names a foreign origin; a client that sends neither header (`curl`, server-to-server) is still allowed. In-process calls forward the browser's real `Origin` and `Sec-Fetch-Site`.  |
| **RLS bypass check too narrow.** `assertRestrictedLogin` passed a login that inherited table ownership through role membership, or that could `SET ROLE` into a `BYPASSRLS` role.                                                                                                    | The check now uses `pg_has_role(current_user, tableowner, 'USAGE')` and refuses membership of any other superuser or `BYPASSRLS` role, with `allowMembershipOf` for the worker and issuer which legitimately assume the service role.                                                              |
| **Slug could be freed and squatted.** The lock keyed on `status`, so publish → unpublish → rename → republish released a slug another tenant could register.                                                                                                                         | The lock keys on `published_at`; a rename after the first publish answers `409 INVALID_STATE_TRANSITION` with `reason: 'published_before'`, and the UI copy and field state match.                                                                                                                 |
| **Liveness depended on PostgreSQL.** `/api/health` through the bridge built the whole server and answered 503 without a database, which with Neon's scale-to-zero meant the first probe after a suspend failed.                                                                      | The route handler answers `GET` and `HEAD /api/health` statically before `getApi()`. `/api/ready` still reaches Fastify and still needs the database. A declared body over 1 MiB is refused with `413` before the stream is read.                                                                  |
| **Open redirect crash.** A `?next=` containing U+2028 produced `ERR_INVALID_CHAR` and a 500.                                                                                                                                                                                         | `safeNextPath` accepts printable ASCII only.                                                                                                                                                                                                                                                       |

Residual risks accepted for M1 and recorded in `docs/THREAT_MODEL.md`: rate limiting is per function
instance (no shared store without Redis); a non-browser client that sends neither `Origin` nor
`Sec-Fetch-Site` is still allowed to call register and login; and stores outlive the soft-deletion of
their owner until the M4 deletion flow decides otherwise.

## 6. Deployment state

- Vercel project `midnight-shopify` (team scope `mwihotis-projects`, Hobby): root directory `apps/web`,
  framework Next.js, Node 22.x. A repository-root build is refused by the root `vercel.json` guard.
- The only Vercel project variable is `DATABASE_URL` (Production and Preview, stored as a secret): the
  pooled Neon endpoint for the non-owner login `veilcommerce_api`. Everything else the API needs is
  derived at runtime from the platform's own variables (`APP_ENV` defaults to `sandbox`, `APP_BASE_URL`
  to the deployment URL), so no further configuration is required for a deploy.
- Neon: migrations 0000–0005 applied through the direct endpoint; the pooled endpoint is used by the
  application with `prepare: false` for the transaction-mode pooler.
- **The owner must rotate the Neon `neondb_owner` password.** It was pasted into a chat message, which
  makes it exposed by definition. The deployment does not use it; only migrations do. RUNBOOK §10.2.

## 7. Push and deployment

M1 was pushed to `github.com/mwihoti/midnight-shopify` on 2026-12-14 as 70 granular commits
(`2c16dea..84eb564`, 132 files, +15498 / -694). The split tool asserts that the final commit's tree is
byte-identical to the working tree that produced the verification results in §4, so no commit contains
anything that was not tested.

| Check                                        | Result                                                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub Actions `ci.yml` on the pushed `main` | VERIFIED: run 49224414948 succeeded in 3 m 25 s — all four jobs green, including the advisory Playwright job (its first green run on CI)    |
| Vercel production deployment                 | VERIFIED: built in 27 s, "Deployment completed", status **Ready**; all 12 routes present, including `ƒ /api/[[...path]]`; no build warnings |
| Live HTTP checks on the production URL       | **NOT DONE** — see below                                                                                                                    |

The live HTTP checks (`/api/health`, `/api/ready`, register, create store, publish, `/s/<slug>`, and a
second account seeing none of the first account's data) **could not be run from the development
machine**: every `*.vercel.app` host times out at TCP connect from this network, including unrelated
deployments such as `example.vercel.app`, while `vercel.com`, `nextjs.org` and the Vercel API are
reachable. This is an egress restriction on that domain here, not a fault in the deployment, but it
means **no part of M1 has been exercised against the production deployment**. The owner should run the
RUNBOOK §10.1 post-deploy list from an unrestricted network and record the results here; until then the
gate evidence in §3 rests on the local suites only.

## 8. Open items for M2

1. Run the §7 live checks from an unrestricted network and record them.
2. Rotate the Neon owner password (above).
3. ADR-0011 is **Proposed**, not Accepted: the owner's choice of identity provider was never recorded, so
   built-in accounts are an assumption, not a decision. Supabase Auth can still replace the credential
   store because authorisation never depended on it.
4. The Playwright job in CI is still advisory (`continue-on-error: true`) until M6.
5. `audit_events` rows for store lifecycle changes (M1 logs them through pino only).
6. A shared rate-limit store, which needs Redis and therefore paid infrastructure.
