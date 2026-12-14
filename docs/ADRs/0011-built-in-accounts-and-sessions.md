# ADR-0011: Built-in accounts and server-side sessions instead of Supabase Auth for the pilot

- Status: Proposed (implemented pending owner confirmation)
- Date: 2026-12-12
- Deciders: project owner (human; the confirmation dialog of 2026-12-12 was dismissed before an
  answer arrived, see Context); drafted by the M1 docs agent from `docs/M1_DESIGN.md` §3.1-3.3, §4.1,
  §4.2 and §7
- Related: plan §4 (tenancy), §5 (API), §8 (M1 gate), §9 (security), §13; ADR-0006 (Auth row
  superseded by this ADR), ADR-0010 (hosting), ADR-0004 (single host, first-party cookie);
  `docs/M1_DESIGN.md`; THREAT_MODEL T1, T15, T32, T33, T34; `packages/db/README.md`
  (SECURITY DEFINER call sites)

## Context

Plan §2 and ADR-0006 named Supabase Auth as the identity provider, "identity only; authorisation is
enforced server-side in our API". That boundary was kept throughout M0: `users.auth_user_id` is an
opaque subject, every repository takes a scope derived on the server, and RLS keys on
`app.current_user_id`, never on a Supabase JWT.

Facts at the start of M1 (2026-12-12):

- No Supabase project exists. Creating one is an external account (RUNBOOK §0 asks for owner
  approval) and the free tier pauses a project after about a week without activity, which would make
  the pilot's login stop working between demos.
- The owner supplied a Neon Postgres project instead (ADR-0010, RUNBOOK §10.2). Postgres is
  therefore the one managed store the pilot has.
- The owner was asked "Supabase Auth or built-in email + password accounts?" The dialog was
  dismissed before an answer arrived. The recommended option, built-in accounts, was implemented so
  that the M1 gate (two merchant accounts cannot access each other's data) could be exercised; this
  ADR records it as Proposed and lists the confirmation.
- M1 has no email provider (M4 brings transactional email), so no flow that depends on sending an
  email can exist yet.

## Decision

Accounts are email + password records in our own Postgres, and sessions are opaque server-side
tokens in an `HttpOnly` cookie. Authorisation is unchanged: `withUserScope(userId)` and the RLS
policies of 0001-0003 decide what a request may see.

### Credential storage (`docs/M1_DESIGN.md` §3.1)

- `users.auth_user_id` keeps its column (NOT NULL, unique) with the meaning "identity-provider
  subject"; for built-in accounts it is a random UUID generated at registration.
- New table `user_credentials`: `user_id uuid PK FK users(id) ON DELETE CASCADE`,
  `password_hash text NOT NULL`, `password_changed_at timestamptz NOT NULL DEFAULT now()`,
  `created_at`, `updated_at`.
- Hash format `scrypt$<N>$<r>$<p>$<salt_b64>$<hash_b64>` using `node:crypto` scrypt with
  N = 32768, r = 8, p = 1, a 32-byte random salt and a 32-byte derived key. Parameters are stored in
  the string so they can be raised later per row. No pepper in M1. Comparison uses
  `timingSafeEqual`; a login for an unknown email still runs one scrypt against a fixed dummy hash so
  timing does not distinguish the two cases. Passwords are 10..256 characters (zod schema in
  `@veilcommerce/shared`).

### Sessions (`docs/M1_DESIGN.md` §3.1, §4.1)

- New table `sessions`: `id uuid PK`, `user_id uuid FK users(id) ON DELETE CASCADE`,
  `token_hash text NOT NULL UNIQUE` (hex SHA-256 of a 32-byte random token; the raw token exists only
  in the cookie), `created_at`, `expires_at timestamptz NOT NULL`, `last_seen_at timestamptz NOT NULL
DEFAULT now()`, `revoked_at timestamptz NULL`, `user_agent text NULL` (truncated to 256 by the app),
  index on `user_id`.
- Cookie `vc_session=<token>`; `HttpOnly; Path=/; SameSite=Lax; Max-Age=<SESSION_TTL>`; `Secure`
  when `APP_BASE_URL` is https **or** `APP_ENV !== 'local'`. Set by register and login; cleared
  (`Max-Age=0`) by logout. `SESSION_TTL_HOURS` is 1..720, default 720 (30 days).
- `plugins/session.ts`: on every request, if the cookie is present, hash it and resolve the user
  through `resolveSession` under `withPublicScope`; decorate `request.user = { id } | null`. A user
  id from a header or body is never trusted. `requireUser()` answers `401 UNAUTHENTICATED`.

### RLS and SECURITY DEFINER lookups (`docs/M1_DESIGN.md` §3.2, §3.3)

- `user_credentials` and `sessions` have RLS enabled with self-only policies
  (`user_id = veilcommerce_current_user_id()` for `USING` and `WITH CHECK`), grants from 0001's
  default privileges.
- Two functions are the only identity paths that run without a user scope, so request handling
  never needs `veilcommerce_service`:
  - `veilcommerce_login_lookup(p_email text) RETURNS TABLE (user_id uuid, password_hash text)`:
    `users JOIN user_credentials` on `email = lower(p_email)` and `deleted_at IS NULL`. STABLE,
    SECURITY DEFINER, `SET search_path = public, pg_temp` (temp schema last, per the Postgres
    SECURITY DEFINER advice, so a caller cannot shadow `users`, `sessions` or `now()` with a temp
    object), EXECUTE granted to `veilcommerce_app`.
  - `veilcommerce_session_user_id(p_token_hash text) RETURNS uuid`: the `user_id` of the session with
    that hash where `revoked_at IS NULL AND expires_at > now()` and the user is not deleted; updates
    `last_seen_at` when it is older than 5 minutes. VOLATILE, SECURITY DEFINER, same grants.
  - Both are reviewed call sites listed in `packages/db/README.md` next to the service-role list.

### CSRF rule (`docs/M1_DESIGN.md` §4.1)

`plugins/csrf.ts`: for `POST`, `PUT`, `PATCH` and `DELETE` requests that carry the session cookie,
require `Sec-Fetch-Site` in {`same-origin`, `none`} **or** an `Origin` header whose origin equals
the origin of `APP_BASE_URL` (fallback: `Referer` origin); otherwise `403 FORBIDDEN` with
`details.reason = 'csrf'`. Requests without the cookie (register, login) carry no ambient
authority; they are rate limited, and additionally refused when `Sec-Fetch-Site` is present and
not `same-origin`/`none` or when an `Origin` header differs from `APP_BASE_URL` (a browser-driven
login-CSRF). A cookie-less request with neither header (non-browser client) is allowed. Server
actions are further protected by Next's own Origin/Host check and by `SameSite=Lax`
(THREAT_MODEL T15).

### Routes and rate limits (`docs/M1_DESIGN.md` §4.2)

- `POST /v1/auth/register`, `POST /v1/auth/login`, `POST /v1/auth/logout`, `GET /v1/auth/me`
  (contract in `apps/api/routes.md`; added to `/v1` before the freeze).
- Registration creates, in one `withUserScope` transaction with a pre-generated user id: the
  `users` row, the `user_credentials` row, one `organizations` row (`owner_id` = the user) and one
  `memberships` row with role `owner`. `orgName` defaults to the email's local part. A duplicate
  email is `409 CONFLICT` with `details.field = 'email'`.
- Login failures return the same `401 UNAUTHENTICATED` body for an unknown email and a wrong
  password.
- Register and login are limited to 10 requests/min per IP; everything else keeps the global
  120/min (per function instance on Vercel, ADR-0010).
- **Not in M1:** email verification, password reset, invitations, passkeys, OAuth, session listing.
  Email verification and password reset wait for the transactional email provider in M4.

## Consequences

Positive:

- No external identity service, no second account to create, nothing that pauses when idle. Login
  depends on the same Postgres the rest of the request already needs.
- Sessions are revocable server-side (`revoked_at`, `revokeAllSessions`) and hashed at rest; a
  database read leaks no usable cookie.
- Request handling never touches the BYPASSRLS role: the two SECURITY DEFINER functions are narrow
  and auditable, and the connection-role check of THREAT_MODEL T1 applies to the whole API.
- The identity-provider boundary ADR-0006 promised is preserved: `auth_user_id` is still an opaque
  subject and nothing in the authorisation path knows how the user proved who they are.

Negative:

- **We own credential storage** (THREAT_MODEL T32): scrypt parameters, salt handling, future
  re-hashing and a possible pepper are our responsibility. The parameters are recorded in each hash
  so they can be raised without a migration.
- **Email enumeration on register until verification exists** (THREAT_MODEL T33): `409` for an
  existing email tells an attacker that address has an account. Login does not leak (identical
  bodies, dummy scrypt run). Accepted for the pilot; closed when M4's email provider enables
  "we sent you a link" responses.
- **Per-instance rate limits** (THREAT_MODEL T34) weaken the only brute-force control on login while
  the API runs on Vercel without Redis (ADR-0010).
- No password reset means a merchant who forgets a password needs an operator (RUNBOOK) until M4.
- No multi-factor or passkey option in the pilot.

Neutral:

- The Supabase variables (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
  `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`) stay in the env schema as optional
  placeholders, reserved for a future provider. `.env.example` keeps them; nothing reads them in M1.
- `apps/web` does not introduce a `proxy.ts`/middleware for token refresh: opaque server sessions
  need none.

## Alternatives considered

| Alternative                                  | Why not (now)                                                                                                                                                                                                                                                            |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Supabase Auth (the plan's choice)            | No project exists; creating one is an external account needing approval; the free tier pauses after about a week idle; adds JWT verification, a browser SDK and a second secret store to the pilot. Remains the documented migration target below                        |
| Auth.js / Lucia-style session libraries      | The pieces they provide (cookie, session table, CSRF) are a few hundred lines here and must fit Fastify + Drizzle + RLS; the libraries assume their own adapters and (for Auth.js) OAuth-first flows. Fewer dependencies to pin and audit (plan §13 supply-chain stance) |
| Passkeys (WebAuthn) as the primary factor    | Needs a relying-party id tied to the final hostname (ADR-0004 moves hosts later), account recovery flows and an email channel for enrolment on a second device; a good M6+ addition on top of sessions, not a replacement                                                |
| Magic links / email OTP only                 | No email provider until M4; a merchant could not log in at all in M1                                                                                                                                                                                                     |
| JWT access tokens instead of opaque sessions | Not revocable without a denylist (which is a session table again); the API and web share a host so there is no cross-service verification to optimise                                                                                                                    |

## Migration path to Supabase Auth or another provider

Because authorisation never depended on the credential store, switching providers is contained:

1. `users.auth_user_id` becomes the provider's subject (Supabase `auth.users.id`, an OIDC `sub`).
   Existing built-in users are linked on first login by verified email, or re-registered.
2. `user_credentials` stops being written and is dropped in a later migration;
   `veilcommerce_login_lookup` is dropped with it.
3. Sessions can stay ours (the provider authenticates, we still mint `vc_session`) or be replaced by
   the provider's cookie, in which case `plugins/session.ts` is the single place that changes and
   `veilcommerce_session_user_id` is dropped.
4. `withUserScope`, the RLS policies, the repositories and every `/v1/stores*` route are untouched.
5. The Supabase env variables already exist in the schema; they change from optional to required
   for that provider only.

## Required confirmations

- [ ] Project owner confirms built-in email + password accounts for the pilot (the 2026-12-12
      dialog was dismissed without an answer). On confirmation the status becomes Accepted and the
      ADR-0006 Auth row is retired.
- [ ] Project owner accepts the email-enumeration behaviour on register until M4 (T33), or asks for
      a "check your inbox" flow to be pulled into M4's email work explicitly.
- [ ] Project owner decides whether a Supabase (or other) provider is required before the pilot, in
      which case the migration path above becomes an M4/M6 task.

## Follow-ups

- **M4:** email verification on register, password reset by emailed token, and the enumeration-safe
  response shape (T33).
- **M4/M6:** a pepper held outside the database (environment or secret manager) and a documented
  re-hash-on-login procedure for raising scrypt parameters (T32).
- **M6:** session listing and "sign out everywhere" in the dashboard (`revokeAllSessions` exists);
  audit rows for register, login and logout (M1 logs through pino only).
- **M6:** shared rate-limit store or an account-level lockout for login (T34, ADR-0010 follow-up).
- **Later:** passkeys as a second factor once the canonical host is final (ADR-0004 P1).
