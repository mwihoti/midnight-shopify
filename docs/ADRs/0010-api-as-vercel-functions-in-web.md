# ADR-0010: Serve the HTTP API as Vercel functions inside apps/web

- Status: Proposed (owner decision 2026-12-12 in chat; implemented in M1; the confirmations below
  are still open)
- Date: 2026-12-12
- Deciders: project owner (human); drafted by the M1 docs agent from `docs/M1_DESIGN.md` §1, §2,
  §5.1 and the 2026-12-12 route-handler spike
- Related: plan §2 (hosting shape), §8 (M1), §13 (no paid infrastructure); ADR-0006 (superseded in
  part by this ADR), ADR-0004 (single canonical host), ADR-0011 (identity); `docs/M1_DESIGN.md`;
  RUNBOOK §10.1, §10.2; THREAT_MODEL T16, T19, T34

## Context

Plan §2 and ADR-0006 fixed the hosting shape as "Vercel for web, separate persistent Docker service
for API/worker". M0 delivered `apps/api` as a Fastify 5 server built for that Docker tier. No such
host exists: plan §13 forbids paid infrastructure without written authorisation, and the only
deployment target created so far is the Vercel project `midnight-shopify` (team scope
`mwihotis-projects`, Hobby (free) plan, Root Directory `apps/web`, production URL
https://midnight-shopify.vercel.app, created 2026-12-11). The deployment of commit 2c16dea succeeded
there. The root `vercel.json` fails a repository-root build on purpose (RUNBOOK §10.1).

On 2026-12-12 the owner decided to start M1 now, to run the HTTP API as Vercel serverless functions
inside the existing Next.js project (free tier only) instead of the plan's Fastify-on-Docker host,
and supplied a Neon Postgres project (Postgres 18.7; pooled endpoint for the application, direct
endpoint for migrations). Migrations 0000-0004 were applied over the direct endpoint on 2026-12-12 and
a dedicated non-owner login role `veilcommerce_api` was created and verified (RUNBOOK §10.2,
THREAT_MODEL T1).

A spike on 2026-12-12 established that the existing Fastify application can be hosted unchanged
behind a Next.js route handler:

- `apps/web/app/api/[[...path]]/route.ts` forwards each Web `Request` to the Fastify instance with
  `app.inject()`; a Vercel-style build passes with no `.env` and no Compact compiler.
- Responses for `/api/v1/meta`, `/api/nope` (404 envelope) and `/api/v1/stores` were byte-identical
  to a direct `inject()`; a raw JSON body round-tripped byte-for-byte (sha256 compared).
- Cold path about 1.3-1.8 s from `next start` to the first `/api/health`; first request 300-800 ms;
  warm requests under 20 ms.
- Route chunk 1.43 MB minified. Turbopack bundles `fastify`, `pino` and `postgres` (no
  `serverExternalPackages` needed).
- `packages/db/src/migrator.ts` had to derive `MIGRATIONS_FOLDER` from `import.meta.url` because
  Turbopack leaves `import.meta.dirname` undefined.
- Next's `headers()` overrides same-named helmet headers on `/api/*`.

Vercel Hobby runtime limits (Vercel documentation, checked 2026-12-12): 300 s maximum function
duration; 2 GB memory / 1 vCPU; 4.5 MB request and response body limit; 250 MB bundle; 1 M
invocations, 4 CPU-hours and 360 GB-hours per month; exceeding the included usage pauses all
deployments (`503 DEPLOYMENT_PAUSED`, no automatic resume); cron at most once per day with +/-59 min
precision; Fluid compute is the default, with instance reuse between requests.

The Vercel project's Node.js version was pinned to 22.x on 2026-12-12 (it was 26.x), matching
`.node-version` and CI.

## Decision

1. **`apps/api` stays the single source of truth for the HTTP API.** `buildServer()` (Fastify 5,
   zod validator, error envelope `{ error: { code, message, requestId, details? } }`, helmet, CORS
   pinned to `APP_BASE_URL`, rate limits, `/health`, `/ready`, `/v1/*`) is what runs everywhere; it
   is not rewritten as Next.js route handlers. `pnpm dev` still runs it standalone on `:4000`.
2. **Route-handler bridge.** `apps/web/app/api/[[...path]]/route.ts` (Node runtime, `force-dynamic`,
   `maxDuration = 30`) hosts the same Fastify instance on Vercel: one module-level cached
   `buildServer()` promise per function instance; each request is forwarded with `app.inject()`
   (method, path without the `/api` prefix, query, headers, raw body as a Buffer); the reply is
   converted back to a `Response` (status, headers, `set-cookie` appended per value, `rawPayload`).
   `HEAD` is handled. Incoming `x-veil-*` headers are stripped (none are used in M1; the rule is
   pre-emptive). Two requests never reach Fastify: `GET`/`HEAD /api/health` is answered statically
   by the handler (liveness of the function without touching Postgres; `/api/ready` is the real
   dependency check), and a request whose `content-length` exceeds 1 MiB is refused with `413`
   before the body is read (the Hobby platform limit is 4.5 MB; no M1 route needs more than a few
   KB).
3. **In-process calls from the server side.** Server components and server actions call the API
   through the same cached instance (`lib/api/server.ts` → `inject`), never over HTTP to their own
   deployment URL (preview deployments sit behind Vercel Authentication; a self-fetch would hit that
   wall). They forward the incoming `cookie`, `origin` and `sec-fetch-site` headers (falling back to
   `Origin = APP_BASE_URL` only when the browser sent neither), pass the trusted client IP as
   `remoteAddress` (rule 4) and apply `set-cookie` from the reply through Next's `cookies()`.
   `apiCall` returns `{ ok, status, data | error, setCookies }`. Browser code, when it exists
   (M2+), uses the same-origin path `/api` (`NEXT_PUBLIC_API_BASE_URL ?? '/api'`).
4. **Client IP is trusted only from a known proxy.** Both the route handler and `apiCall` pass
   `remoteAddress` to `inject` when `VERCEL === '1'`, taken from Vercel's platform-set
   `x-forwarded-for` (first entry) / `x-real-ip`. Self-hosted, the forwarded address is used only
   when `TRUST_PROXY` names the proxy; otherwise no address is passed and the Fastify `TRUST_PROXY`
   policy of M0 stands (THREAT_MODEL T16/T19). Consequence: rate limits on the UI path (register,
   login and dashboard server actions) are per client IP on Vercel; a self-hosted deployment without
   `TRUST_PROXY` shares one bucket for every browser on that path.
5. **Rate limits are per function instance** (in-memory store). Accepted for M1; a shared store needs
   Redis, which this topology does not have. Register and login get 10 requests/min per IP; the
   global limit stays 120/min.
6. **Persistent processes are not deployed in M1.** `apps/worker`, `apps/privacy-issuer`, the Hushh
   settlement watcher and anything that proves, submits or polls stay persistent processes (Docker,
   `pnpm dev`). Vercel Hobby cron (once a day, +/-59 min) is not a substitute. ADR-0006's rule "no
   proof generation or chain submission inside a serverless request handler" stands.
7. **Node 22.x** on the Vercel project; local development on Node 26 is tolerated as before.
8. **Environment split** (`docs/M1_DESIGN.md` §2). A narrower `apiEnvSchema` / `loadApiEnv()` is
   introduced for the HTTP API (`NODE_ENV`, `APP_ENV`, `LOG_LEVEL`, `APP_BASE_URL`, `DATABASE_URL`,
   `TRUST_PROXY`, optional `REDIS_URL`, `SESSION_TTL_HOURS`, the Midnight/Hushh network ids and the
   production-money guard); `apps/worker` and `apps/privacy-issuer` keep the full `loadServerEnv()`.
   When `REDIS_URL` is absent `/ready` reports `redis: "not-configured"`. The env-less Vercel build
   keeps working; at runtime the Vercel project receives `DATABASE_URL` (the `veilcommerce_api`
   pooled URL) and nothing else is required. `NEXT_PUBLIC_API_BASE_URL` becomes optional.
9. **Build configuration.** `next.config.ts`: `transpilePackages` gains `@veilcommerce/api` and
   `@veilcommerce/db`; `outputFileTracingIncludes: { '/api/**': ['../api/package.json'] }` because
   the version module reads it at runtime. The header merge (Next's `headers()` from
   `lib/security-headers.ts` wins over helmet's same-named headers on `/api/*`: `X-Frame-Options:
DENY`, HSTS 2 years) is accepted; the route handler does not undo it. CSP stays report-only.

### What this ADR supersedes in ADR-0006

| ADR-0006 section        | Item                                                                            | Status after this ADR                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Deployment topology (1) | "`apps/web` deploys to Vercel ... it calls the API"                             | Superseded: `apps/web` hosts the API as a function and calls it in-process                                                                    |
| Deployment topology (2) | "`apps/api` ... run as persistent Docker services"                              | Superseded for `apps/api` only. `apps/worker` and `apps/privacy-issuer` remain persistent processes; webhook ingress hosting is decided in M3 |
| Deployment topology (4) | "No proof generation or chain submission ever runs inside a serverless handler" | Unchanged                                                                                                                                     |
| Stack table, Database   | "PostgreSQL 17 with Drizzle ORM"                                                | Stack unchanged; the deployed instance is Neon Postgres 18.7 while local compose stays 17 (see Follow-ups)                                    |
| Stack table, Auth       | "Supabase Auth (identity only)"                                                 | Superseded by ADR-0011, not by this ADR                                                                                                       |
| Alternatives            | "Next.js API routes for everything: serverless handlers cannot host long jobs"  | Still true for long jobs; no longer a reason to keep the request/response API off serverless (see Follow-ups)                                 |

Everything else in ADR-0006 (languages, frameworks, package consumption, environment validation) is
unchanged.

## Consequences

Positive:

- One deployment target and one secret store for the pilot instead of two (ADR-0006 listed the
  split as a negative). The web app and the API share a hostname, so the session cookie is
  first-party and CORS is trivially same-origin (ADR-0004).
- No paid infrastructure: plan §13 is satisfied by the Hobby plan plus the owner's Neon project.
- The Fastify application, its tests and its error envelope are reused unchanged; the local
  `pnpm dev` topology (`:3000` + `:4000`) keeps working, and the M6 Docker option is not foreclosed
  because `apps/api` still has its own entrypoint and esbuild bundle.
- Server components never make HTTP calls to themselves; preview deployments behind Vercel
  Authentication work without a bypass token.

Negative:

- **Hobby limits are hard limits.** 300 s per function (the handler sets 30 s), 4.5 MB request and
  response bodies, 2 GB / 1 vCPU, 250 MB bundle. Anything that needs to stream a large file or run
  for minutes cannot live behind `/api/*`; M4 downloads must be signed-URL redirects (already the
  plan), and the worker must run elsewhere.
- **Pause risk.** Exceeding the monthly included usage (1 M invocations, 4 CPU-hours, 360 GB-hours)
  pauses every deployment with `503 DEPLOYMENT_PAUSED` and there is no automatic resume. A traffic
  spike or an abuse loop takes the pilot offline until a human acts. There is no budget alert in the
  repository; this is an open item for M6.
- **No streaming.** The bridge reads the whole Fastify `rawPayload` into one `Response`. Fine for
  JSON DTOs, unusable for file bodies.
- **Per-instance rate limits** (THREAT_MODEL T34). Fluid compute reuses instances, so limits are
  not useless, but a client that lands on several instances gets several budgets. Register/login
  are the sensitive routes and get the tighter 10/min. An earlier draft of the in-process caller set
  no `remoteAddress`, which made every server action in a function instance share one bucket; the
  implemented rule 4 keys the UI path by client IP as well (fixed during the M1 review).
- **Cold starts.** Roughly 1.3-1.8 s to first `/api/health` after a cold boot plus 300-800 ms for
  the first request; Neon scale-to-zero adds its own first-query latency (RUNBOOK §10.2). Warm
  requests are under 20 ms.
- **Header merge.** Next's `headers()` silently wins over helmet for same-named headers on `/api/*`.
  Today the Next values are the stricter ones; a future change to `lib/security-headers.ts` affects
  the API without any change in `apps/api`.
- **Bundling.** Turbopack bundles `fastify`, `pino` and `postgres` into a 1.43 MB route chunk and
  changed one `import.meta.dirname` assumption in `packages/db`. Future dependencies with native
  modules or dynamic requires may need `serverExternalPackages`.
- **Two environment schemas** (`loadApiEnv` and `loadServerEnv`) must be kept consistent.

Neutral:

- `/ready` on Vercel reports `redis: "not-configured"`; it is not a failure.
- `/api/health` on Vercel is the bridge's static answer, not Fastify's: it proves the function is
  deployed and routable, nothing about Postgres. Post-deploy checks run `/api/health` first, then
  `/api/ready` (RUNBOOK §10.1). Standalone on `:4000`, `/health` is still Fastify's own route.
- The `413` pre-check happens before Fastify's `bodyLimit`; a client that lies in `content-length`
  still meets Fastify's own limit afterwards.
- Two Postgres major versions are in play (compose 17, Neon 18.7). No incompatibility is known; the
  migrations ran unchanged on 18.7.
- The route handler strips `x-veil-*` headers although nothing uses them yet.

## Alternatives considered

| Alternative                                        | Why not (now)                                                                                                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rewrite the API as native Next.js route handlers   | Throws away the tested Fastify server (validation, envelope, helmet, CORS, rate limit, raw-body webhook scope) and leaves `apps/api` with no standalone process for M6 Docker or local `:4000`; two implementations of one contract during the rewrite                         |
| A second Vercel project for `apps/api`             | Two deployments and two secret stores again; cross-origin cookies between `*.vercel.app` hosts (third-party cookie rules, CORS with credentials); preview deployments of the API behind Vercel Authentication would block the web app's calls; nothing gained on the free tier |
| Keep the plan's persistent Docker host for the API | No host exists and none may be paid for (plan §13); a free container host would be a third platform to run and secure; the owner explicitly chose Vercel functions on 2026-12-12                                                                                               |
| Run the worker as a Vercel cron                    | Hobby cron runs at most once a day with +/-59 min precision; outbox processing, Hushh polling (RUNBOOK §11.7) and reconciliation need minutes-level cadence and durable connections; ADR-0006's serverless rule for proving and submission stands                              |

## Required confirmations

- [ ] Project owner confirms that the pilot API runs on the Vercel Hobby plan and accepts the pause
      behaviour (`503 DEPLOYMENT_PAUSED`, manual resume) as a known availability risk until M6.
- [ ] Project owner confirms the Neon project stays on its free tier and that the owner connection
      string is rotated in the Neon console once M1 wiring is finished (RUNBOOK §10.2).
- [ ] Project owner confirms where `apps/worker` (and the Hushh watcher) will run for M3, since no
      persistent host exists and this ADR does not provide one.
- [ ] Project owner confirms that plan §2's hosting sentence is replaced by this ADR for the pilot
      (the confirmations in ADR-0006 remain open for the rest of the stack).

## Follow-ups

- **Shared rate-limit store** once any Redis exists (M3/M4 if the worker brings one), or an
  alternative such as a Postgres-backed counter for the auth routes only.
- **M4 downloads:** signed-URL redirects, never a body through `/api/*` (4.5 MB limit, no streaming).
- **M3 worker and webhook ingress:** decide the host for `apps/worker`; decide whether
  `/v1/webhooks/*` stays on the function (request/response, raw body preserved, fits) or moves with
  the worker.
- **Revisit ADR-0006 "Alternatives considered"** when M6 decides the production topology: the
  "Next.js API routes" row needs the nuance recorded above.
- **Budget alerting** for Vercel usage and a documented resume procedure (RUNBOOK §9/§10, M6).
- **Postgres version alignment** (compose 17 vs Neon 18.7): either move compose to 18 or record the
  tested pair in RUNBOOK §3 (M6).
- **`docs/M1_REPORT.md`:** live check on the production URL (register, create, publish, public page,
  second-account isolation, `/api/health`, `/api/ready`) and the measured cold-start figures.
