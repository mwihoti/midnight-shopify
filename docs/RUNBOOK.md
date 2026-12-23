# VeilCommerce runbook (initial, M0)

Status: living document. Covers local development at milestone M0. Deployment, backup and incident
sections are placeholders that M6 must fill before any pilot.

## 0. Standing rules

- **No mainnet.** `MIDNIGHT_NETWORK_ID` and `HUSHH_NETWORK` must never contain `mainnet`; the env
  guards refuse it. Local work uses the `undeployed` devnet; public test networks (`preview` for
  Midnight work, `preprod` for Hushh) only after the owner approves.
- **No production money.** Keep `APP_ENV=local` or `sandbox` and `ALLOW_PRODUCTION_PAYMENTS=false`.
  `PAYMENT_PROVIDER=fake` is a visibly labelled SIMULATION.
- **No paid infrastructure without explicit authorisation** (plan §13): no Vercel paid plans,
  managed databases, hosts, provider accounts or domains unless the owner says so in writing.
- **Never commit secrets**, wallet seeds or provider tokens. `.env` is gitignored; `.env.example`
  holds placeholders only. Database connection strings live only in the gitignored `.env` and in the
  Vercel project environment; the Neon **owner** URL never goes into Vercel (§10.2).
- **Memory budget.** Development machines may have ~4 GB free; run one heavy build at a time and
  stop containers you are not using.

## 1. Prerequisites

| Tool             | Version                                    | Notes                                                                                                                                                                                                                             |
| ---------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js          | 22 LTS (engines `>=22`; 24 also works)     | `.node-version` = 22. Node 23 is known not to install Midnight deps                                                                                                                                                               |
| pnpm             | 12.4.2 (`packageManager` field)            | `corepack enable` or `npm i -g pnpm@12.4.2`                                                                                                                                                                                       |
| Docker + Compose | recent (Compose v2)                        | PostgreSQL 17 and Redis 7 for local dev                                                                                                                                                                                           |
| Compact CLI      | `compact-v0.5.3` + `compact update 0.37.0` | Optional. Without it the contracts package prints a SKIPPED banner and `pnpm typecheck/test/build` stay green; `pnpm contracts:*` and CI require it; see §5. Hushh adds toolchain 0.36.1 side by side (`--no-set-default`), §11.2 |
| git              | any recent                                 |                                                                                                                                                                                                                                   |

## 2. Local setup (fresh clone)

```sh
pnpm install                                   # uses the committed lockfile; pnpm 12 asks you to approve build scripts once
cp .env.example .env                           # placeholders only; edit if your ports differ
docker compose -f infra/docker-compose.yml up -d --wait   # PostgreSQL + Redis; --wait returns only once healthy
                                               # (without it, db:migrate on a fresh volume races initdb and fails)
pnpm db:migrate                                # drizzle migrations against DATABASE_URL
pnpm db:seed                                   # local demo merchant/store/product (dev only)
pnpm dev                                       # turbo: web :3000, api :4000, issuer :4100, worker
```

Checks:

```sh
pnpm lint && pnpm typecheck && pnpm test       # CI runs the same plus format:check, migrate, seed, build;
                                               # db/redis suites need the compose services (they skip loudly
                                               # locally, fail in CI); contracts need the Compact CLI (skip
                                               # loudly locally, separate CI job)
curl -s localhost:4000/health                  # {"status":"ok","service":"api","version":"0.0.1","uptimeSeconds":n}
curl -s localhost:4000/ready                   # {"status":"ok","checks":{"db":...,"redis":...,"process":...}} or 503
curl -s localhost:4100/health                  # {"status":"ok","service":"privacy-issuer","milestone":"M0",...}
```

The issuer's `/v1/*` routes answer `503` until `ISSUER_INTERNAL_TOKEN` (>= 32 chars) is set in
`.env`; `.env.example` deliberately leaves it empty and the issuer refuses values that look like
template placeholders (`PLACEHOLDER`, `CHANGE_ME`, `example`, ...). Generate one with
`openssl rand -hex 32`, then call the routes with the `x-veilcommerce-internal-token` header.
`ISSUER_BIND_HOST` and `API_BIND_HOST` default to loopback (`127.0.0.1`): neither HTTP service is
reachable from the LAN or Docker bridge networks unless you set them explicitly (containers use
`0.0.0.0`; the process logs a warning for any non-loopback bind).

Built artefacts (not needed for `pnpm dev`):

```sh
pnpm build                                      # libs: tsc; node apps: esbuild bundle -> apps/<app>/dist/index.js; web: next build
pnpm --filter @veilcommerce/api start           # node dist/index.js; same for worker and privacy-issuer
```

The node-app bundles inline the `@veilcommerce/*` libraries and keep third-party packages external,
so they run with the app's own declared dependencies (what `pnpm deploy --filter <app>` will give the
M6 images). CI builds them and boots each one (`/health`, `/ready`, worker SIGTERM exit 0).

If `pnpm install` stops with a message about build scripts, the approved list is in
`pnpm-workspace.yaml` (`allowBuilds`); do not approve additional packages without review.

## 3. Compose services

`infra/docker-compose.yml` (owned by the infra task) runs:

- PostgreSQL 17 on `localhost:5432`, user/password/db `veilcommerce` (matches
  `DATABASE_URL` in `.env.example`).
- Redis 7 on `localhost:6379` (matches `REDIS_URL`).

Common operations:

```sh
docker compose -f infra/docker-compose.yml ps
docker compose -f infra/docker-compose.yml logs -f postgres
docker compose -f infra/docker-compose.yml down          # keep volumes
docker compose -f infra/docker-compose.yml down -v       # DESTROY local data (dev only)
```

The Midnight local devnet (node, indexer, proof server) is **not** part of this compose file; it
is a separate compose file next to the contract package so it never starts by accident. See
`docs/spikes/midnight-research.md` §6 for images, ports and RAM notes. The Hushh localnet
(`packages/payments-hushh/compose.localnet.yml`, §11) uses the same images and ports under a
different project name: never run both at once.

## 4. Database: migrate, seed, reset

```sh
pnpm db:generate     # drizzle-kit generate: new migration from schema changes (review the SQL!)
pnpm db:migrate      # apply pending migrations to DATABASE_URL
pnpm db:seed         # idempotent dev seed; refuses to run when APP_ENV=production (db task)
```

Rules: migrations are committed and reviewed; never edit an applied migration, add a new one.
To reset locally: `docker compose -f infra/docker-compose.yml down -v && docker compose -f infra/docker-compose.yml up -d --wait`,
then migrate and seed again. Always wait for the healthcheck before `db:migrate`: on a fresh volume
Postgres is still running `initdb` for a few seconds and the migrator fails with an opaque
`Failed query: CREATE SCHEMA ...` error.

Database roles (RLS): `veilcommerce_app` is subject to the tenant policies, `veilcommerce_service`
bypasses them. The scope helpers in `packages/db/src/client.ts` switch role with `SET LOCAL ROLE`,
which is **not** a privilege boundary: whatever login user opened the connection can be restored with
`RESET ROLE`. The dev/CI `DATABASE_URL` user is the Postgres superuser, so RLS protects nothing
there except in the tests that assume the app role on purpose. Any shared/sandbox/production
deployment must create two non-superuser, non-owner LOGIN users: one for the API granted only
`veilcommerce_app`, one for the worker/webhook/reconciliation processes granted
`veilcommerce_service`. `pnpm db:provision-roles` creates both (§10.2). The API runs
`assertRestrictedLogin` (`packages/db/src/client.ts`) in `buildServer()` before `/ready` goes green:
outside `APP_ENV=local` it refuses to start when the `DATABASE_URL` login is a superuser, has
BYPASSRLS, owns a table in `public`, inherits table ownership through role membership
(`pg_has_role`) or is a member of a superuser/BYPASSRLS role; locally it logs one warning instead
(the compose superuser trips every check).

## 5. Contracts (Compact)

```sh
# Pinned CLI release (ADR-0008: never releases/latest). Verify the installer before running it;
# the expected SHA-256 is COMPACT_INSTALLER_SHA256 in .github/workflows/ci.yml.
curl --proto '=https' --tlsv1.2 -LsSf -o /tmp/compact-installer.sh \
  https://github.com/midnightntwrk/compact/releases/download/compact-v0.5.3/compact-installer.sh
echo "5ad9c8f53dd09c39ebd4290dc47d1742d36b01ad65859eed41e7658ac65bdff8  /tmp/compact-installer.sh" | sha256sum --check
sh /tmp/compact-installer.sh
compact update 0.37.0        # pin the validated toolchain (ADR-0008); never bare `compact update`
compact compile --version    # expect 0.37.0
pnpm contracts:compile       # compact compile -> contracts/purchase-entitlement/src/managed (gitignored)
pnpm contracts:test          # compact-runtime simulation tests, no Docker, no proofs
```

Running the full local network test (deploy + submit + read back) is opt-in and documented in the
contract package and the spike (§6); it needs roughly 2 GB of free RAM for three containers.

## 6. Environment variables

The schema is `packages/config/src/env.ts`; `.env.example` lists every variable with a comment.
Node apps load the repo-root `.env`; Next.js reads `NEXT_PUBLIC_*` mirrors. Server-only values
(`SERVER_ONLY_KEYS`) must never be prefixed `NEXT_PUBLIC_`.

Validation runs at boot and reports all problems at once. If an app exits with an env error, fix
`.env`; do not weaken the schema.

**Turbo filters the shell environment.** `pnpm dev/build/lint/typecheck/test` go through
`turbo run`, which hands a task only the variables declared in `turbo.json` (strict env mode) and
hashes them into the cache key. Declared today: `globalEnv` = `NODE_ENV`, `APP_ENV`, `CI`,
`DATABASE_URL`, `REDIS_URL`, `APP_BASE_URL`, `TRUST_PROXY`, `RATE_LIMIT_MAX`, `SESSION_TTL_HOURS`,
`LOG_LEVEL`, `STORAGE_DRIVER`, `STORAGE_FS_ROOT`, `STORAGE_SINK_SECRET`, `MAX_ASSET_BYTES`,
`MAX_SINK_UPLOAD_BYTES`, `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
`R2_REGION`; `globalPassThroughEnv` (reaches the task, not part of the hash) = `VERCEL`, `VERCEL_*`,
`HUSHH_SYNC`, `VEIL_REQUIRE_COMPACT`, `STORAGE_TEST_S3_*`. A variable set in the shell but missing from both lists is
invisible to the task (the repo-root `.env` is read by the apps themselves and is unaffected). Add
the name to `turbo.json` when a new variable must come from the shell; a `pnpm --filter <pkg> run
<script>` call bypasses turbo and sees the whole shell environment.

## 7. Rotating development credentials

Local credentials are throwaway, but rotate them when a laptop is lost, a `.env` was pasted
somewhere, or a screenshot leaked:

1. **PostgreSQL / Redis (local):** `docker compose -f infra/docker-compose.yml down -v`, change
   the password in the compose file (or its env) and `DATABASE_URL`, `up -d`, migrate, seed.
2. **Supabase (local/sandbox project):** regenerate anon and service-role keys in the Supabase
   dashboard; update `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
3. **R2 (sandbox bucket):** create a new API token scoped to the dev bucket, delete the old one,
   update `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` (§12). The token signs upload URLs, so an
   outstanding presigned PUT stops working the moment the old token is deleted; a merchant who was
   mid-upload sees the transfer fail and simply uploads again (the `pending` row is harmless and
   nothing was published).
4. **Upload sink key (`STORAGE_SINK_SECRET`, `fs`/`memory` drivers only):** generate a new one with
   `openssl rand -hex 32` and replace it in `.env`. It is the HMAC key for `PUT /v1/uploads/:token`,
   so anyone holding it can write arbitrary bytes to any object key the sink accepts. Rotate it
   whenever a `.env` leaves the machine, and never use the placeholder from `.env.example`, which is
   public. Outstanding sink tokens stop verifying at once; in-flight uploads fail and are retried.
   Deployments use the `s3` driver and have no sink at all.
5. **Payment provider sandbox key / webhook secret:** rotate in the provider dashboard and update
   `PAYMENT_API_KEY`, `PAYMENT_WEBHOOK_SECRET`; re-register the webhook if the secret is per
   endpoint. Per-merchant secrets (M3+) are rotated per `payment_accounts` row.
6. **Issuer key (test network):** `ISSUER_SECRET_REF` points at secret storage, not the key.
   Generate a new key there, perform the on-chain owner rotation (M5 procedure), then retire the
   old reference. Test DUST only.
7. **Dev wallet seeds:** the official examples' genesis seed (`0000...0001`) is public devnet
   material and holds nothing; any other seed you create for `preview` must be treated as a secret
   and never committed.

Record every rotation (what, when, why) in the incident or change log.

## 8. Backup and restore (placeholder, M6)

- [ ] Automated PostgreSQL backups (daily full + WAL or provider snapshots) for sandbox/production.
- [ ] Restore drill: restore into a scratch database, run migrations check, compare row counts and
      a sample of orders; record the time taken.
- [ ] R2 bucket versioning or replication policy for product assets (M2 stores real merchant files
      from 2026-12-15; see §12). The database and the bucket are two stores that must be restored
      **together**: a `product_assets` row whose object is gone becomes an unbuyable product, and an
      object with no row is an orphan nothing will ever delete. There is no reconciliation job yet
      (M6); until then, restore the bucket to the same point in time as the database dump.
- [ ] Redis is a queue, not a source of truth; outbox rows in PostgreSQL allow re-enqueueing.

Local quick backup: `docker compose -f infra/docker-compose.yml exec postgres pg_dump -U veilcommerce veilcommerce > backup.sql`.

## 9. Incident placeholders (fill in before pilot, M6)

| Scenario                                | First actions (draft)                                                                                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Suspected cross-tenant data exposure    | Disable affected endpoints; snapshot logs/audit events; identify affected tenants; owner notifies merchants                               |
| Webhook secret or provider key leak     | Rotate secret (§7.5); audit `webhook_events` since leak; put affected payment attempts into exception review                              |
| Issuer key compromise                   | Pause the worker's `issue_credential` jobs; rotate owner on chain; reconcile issued commitments against entitlements; revoke unknown ones |
| Payment settled but no delivery         | Check outbox job status and worker logs; re-enqueue by dedupe key; never create a second entitlement manually without checking            |
| Reconciliation finds unknown settlement | Do not fulfil automatically; match by provider invoice id; exception flow                                                                 |
| Proof server / Midnight outage          | Checkout and delivery continue; credential claims show "pending"; retry with backoff                                                      |
| Hushh indexer unreachable / lying       | Watcher retries `UPSTREAM_UNAVAILABLE` (max 10 consecutive); never mark `settled` manually; re-check state after recovery (§11.7)         |
| Database restore needed                 | Follow §8 drill; announce read-only window; verify order and entitlement counts; restore the asset bucket to the same point in time (§12) |
| Upload sink key or R2 token leak        | Rotate per §7.3 / §7.4; outstanding presigned PUTs and sink tokens die with the old credential. List objects written since the leak and compare each with a `verified` `product_assets` row: an object with no row was written by the holder of the key, not by a merchant |
| A quarantined file keeps reappearing    | Expected, not an incident: `complete` deletes the object and keeps the row so the merchant can see why. Nothing serves a quarantined asset and it cannot satisfy the publish precondition. Never "release" one by editing its state; ask for a clean file |

Communication: owner is the single decision maker for merchant/buyer notifications. Keep a
timeline in the incident record from the first alert.

## 10. Deployment (M1 topology; M6 fills in the rest)

Decided 2026-12-12 (ADR-0010, ADR-0011): the pilot runs on exactly two managed services, both on
free tiers, and nothing else.

- **Web + API: Vercel project `midnight-shopify`** (team scope `mwihotis-projects`, Hobby (free)
  plan, created 2026-12-11, Root Directory `apps/web`, Node.js 22.x, production URL
  `https://midnight-shopify.vercel.app`). The Next.js pages and the Fastify API (as the route
  handler `apps/web/app/api/[[...path]]/route.ts`) deploy together; see §10.1.
- **Database: Neon Postgres** (owner-provided project, Postgres 18.7); pooled endpoint for the
  application, direct endpoint for migrations and role provisioning; see §10.2.
- **Not deployed:** `apps/worker`, `apps/privacy-issuer`, the Hushh settlement watcher and the
  "Pay with Hushh" browser island. They remain persistent local processes (`pnpm dev`, Docker) until
  M3 decides a host (ADR-0010 follow-ups). Nothing that proves, submits or polls runs on Vercel.
- Secrets: Vercel project environment (production + preview) and the gitignored `.env`; never the
  repository.
- Observability (M6): pino JSON logs (Vercel function logs today); metrics from plan §9.

### 10.1 Web app and API on Vercel

Plan §13 applies: free tier only unless the owner authorises more. Vercel Hobby limits that shape
the API (Vercel documentation, checked 2026-12-12): 300 s maximum function duration (the handler sets
`maxDuration = 30`), 2 GB memory / 1 vCPU, 4.5 MB request and response body limit, 250 MB bundle,
1 M invocations / 4 CPU-hours / 360 GB-hours per month; **exceeding the included usage pauses all
deployments (`503 DEPLOYMENT_PAUSED`) and nothing resumes them automatically**; cron at most once per
day with +/-59 min precision; Fluid compute by default (instances are reused between requests, so
the cached Fastify instance and the in-memory rate-limit counters survive across warm requests).

**What is deployed.** One Next.js build containing the pages (`/`, `/pricing`, `/register`,
`/login`, `/dashboard/*`, `/s/[slug]`) and the API function: every `/api/*` request is forwarded to
the Fastify `buildServer()` instance with `app.inject()` (path without the `/api` prefix), so
`https://midnight-shopify.vercel.app/api/health`, `/api/ready`, `/api/v1/meta` and `/api/v1/*` are
the same routes `apps/api` serves on `:4000` locally (`apps/api/routes.md`), with two bridge-level
exceptions: `GET`/`HEAD /api/health` is answered statically by the route handler (liveness without
Postgres) and a request whose `content-length` exceeds 1 MiB is refused with `413` before the body
is read. Server components and actions call the same instance in-process, passing the browser's
trusted IP and its `origin` / `sec-fetch-site` headers through; nothing fetches its own deployment
URL (preview deployments sit behind Vercel Authentication).

**What is not deployed.** The worker, the privacy issuer, the Hushh watcher and the Hushh island
(see §10, and item 4 below for the island). `/ready` on Vercel reports `redis: "not-configured"`,
which is expected.

1. **Project settings.** Import `mwihoti/midnight-shopify` in Vercel and set **Root Directory =
   `apps/web`**; set **Node.js version = 22.x** (pinned on 2026-12-12; it was 26.x). The root
   directory is the one setting that cannot live in the repository. Without it Vercel builds from
   the repository root: it auto-detects "Vite" (from the root dev dependencies), runs the root
   `turbo run build` over all packages, and fails in `contracts/purchase-entitlement` because Vercel
   has no Compact compiler; the production URL then shows Vercel's "404 DEPLOYMENT_NOT_FOUND" page.
   That is what happened on 2026-12-11 (first deployment of 35d6e03), after which the setting was
   applied with the CLI:

   ```bash
   npx -y vercel@latest project update midnight-shopify --root-directory apps/web --framework nextjs --scope mwihotis-projects
   ```

   The root `vercel.json` is a guard for this mistake: it makes a root-directory build fail at once
   with a message naming this section. `apps/web/vercel.json` only sets the framework and
   `pnpm run build` (so `prebuild` runs). Vercel detects `pnpm@12.4.2` from `packageManager` and
   installs the whole workspace itself; leave Install Command on automatic. The deployment of
   2c16dea succeeded with these settings.

2. **Environment variables the project needs** (production and preview, set in the Vercel project,
   never in the repository):

   | Variable                                   | Value                                                                                                                                                                    |
   | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
   | `DATABASE_URL`                             | **Required.** The restricted login's **pooled** Neon URL (`veilcommerce_api`, host ending in `-pooler`; `.env` key `DATABASE_URL_NEON_API`). Never the owner URL (§10.2) |
   | `SESSION_TTL_HOURS`                        | Optional, 1..720, default 720 (30 days)                                                                                                                                  |
   | `APP_ENV`, `NEXT_PUBLIC_APP_ENV`           | Optional; default `sandbox` on Vercel (`lib/vercel-env.ts`), so `/dev/*` answers 404 and `assertRestrictedLogin` is enforced                                             |
   | `APP_BASE_URL`, `NEXT_PUBLIC_APP_BASE_URL` | Optional; derived from the deployment URL. Set `APP_BASE_URL` explicitly if a custom production hostname is ever added (CORS, CSRF origin, cookie `Secure`)              |
   | `REDIS_URL`                                | Not set. The API treats it as optional (`/ready`: `not-configured`)                                                                                                      |
   | `NEXT_PUBLIC_API_BASE_URL`                 | **Leave unset**: the browser uses the same-origin `/api`. Another origin breaks every browser island — the upload POSTs carry cookies and the CSRF guard needs `Sec-Fetch-Site: same-origin` |
   | `RATE_LIMIT_MAX`                           | Optional, 1..1000000, default 120 requests/minute per client IP. Lowering is safe; raising weakens abuse protection (T16/T19). Vercel supplies the visitor's address, so each visitor keys its own bucket |
   | `STORAGE_DRIVER`                           | **Required: `s3`.** The default `fs` writes to the function's ephemeral disk; `buildServer()` refuses `fs`/`memory` outside `APP_ENV=local` / `NODE_ENV=test` rather than silently losing merchant files (ADR-0012) |
   | `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | **Required with `s3`** (§12). The access key is server-only; it signs upload URLs and must never reach a `NEXT_PUBLIC_*` name |
   | `R2_REGION`                                | Optional, default `auto` (Cloudflare R2's only value). Set it for another S3-compatible endpoint |
   | `STORAGE_SINK_SECRET`                      | Not set with `s3`: there is no dev sink route to sign for. Required only by `fs`/`memory` |
   | `MAX_ASSET_BYTES`, `MAX_SINK_UPLOAD_BYTES` | Optional. Each may only LOWER its hard maximum (50 MiB and 1 MiB); a larger value is an env error, not a silent clamp |
   | `TRUST_PROXY`                              | Not set on Vercel: the bridge and the in-process calls supply the client IP from the platform `x-forwarded-for` only when `VERCEL=1` (THREAT_MODEL T16). **Self-hosted** behind a proxy: set it to the proxy's address/CIDR, otherwise every browser shares one rate-limit bucket (T19) |
   | Midnight / Hushh / Supabase variables      | Not set; defaults (`undeployed`) apply, mainnet is refused everywhere, Supabase keys are reserved for a future provider (ADR-0011)                                       |

   `buildServer()` refuses to start outside `APP_ENV=local` when `DATABASE_URL` logs in as a
   superuser, BYPASSRLS role or table owner (`assertRestrictedLogin`, THREAT_MODEL T1). The
   production build itself needs no variables at all (`lib/vercel-env.ts`).

3. **Deploy and check.** Push to `main` (production) or any branch (preview). After the deployment,
   in this order:

   ```bash
   curl -s https://midnight-shopify.vercel.app/api/health     # static liveness: answered by the route handler itself, no Postgres
   curl -s https://midnight-shopify.vercel.app/api/ready      # reaches Fastify; needs the database: db ok, redis not-configured
   curl -s https://midnight-shopify.vercel.app/api/v1/meta
   ```

   `GET`/`HEAD /api/health` is answered statically by the bridge so it proves the function is
   deployed even when Neon is unreachable; `/api/ready` is the real check and the first call after a
   Neon suspend may take several seconds (or report `db` unavailable once, §10.2). A request with
   `content-length` above 1 MiB gets `413` from the bridge before the body is read. Expect roughly
   1.3-1.8 s for the first `/api/ready` after a cold start and 300-800 ms for the first real request;
   warm requests are under 20 ms. Then the M1 gate check on the live URL: register account A, sign
   in, create a store, publish it, open `/s/<slug>`; register account B in another browser context,
   confirm the dashboard is empty, A's settings URL answers 404 and a draft slug answers 404
   (`docs/M1_REPORT.md`).

   Then the **M2 gate** on the same deployment, which is the first check that touches the bucket
   (§12), so run it after the storage variables are set:

   - as account A, create a product, upload a small PDF, and confirm the file panel reports it
     `verified` — if it reports `503 storage is not configured`, `STORAGE_DRIVER` is not `s3` or an
     `R2_*` variable is missing; if it reports a quarantine, the bytes did not survive the transfer;
   - click **Publish** and open `/s/<slug>/products/<product-slug>` signed out: the product is
     visible, priced, and offers **no download of any kind**;
   - view the page source and search it for `stores/`, `r2.cloudflarestorage`, `objectKey` and the
     file's SHA-256. None may appear — that is the gate, and `apps/web/e2e/m2-catalogue.spec.ts`
     asserts exactly these substrings against a local build;
   - as account B, open A's product dashboard URL and A's draft product address: both must answer
     404, never 403.

4. **The "Pay with Hushh" island is not built on Vercel.** Vercel has no Compact compiler and the
   compiled contract output is gitignored, so `prebuild` (`scripts/hushh-sync.mjs`) prints a loud
   warning and continues instead of failing (it fails only when `VEIL_REQUIRE_COMPACT=1`, or in
   GitHub Actions where the compiler is installed). The storefront pages do not need the island.
   To ship it from Vercel later: install the Compact toolchain in the build command (same pinned
   installer as `.github/actions/setup-compact`), set `NEXT_PUBLIC_APP_ENV=local` **and**
   `APP_ENV=local` to expose `/dev/hushh-pay`, and expect +25 MiB of static assets. Preview-only.

5. **Reproduce the Vercel build locally** (no `.env`, Vercel's variables, no compiler, no compiled
   output). `apps/web/.env.local` is created by `vercel link` and holds only `VERCEL_OIDC_TOKEN`;
   Next would still load it, so move it aside too (both files are gitignored, as is
   `apps/web/.vercel`):

   ```bash
   mv .env .env.bak && mv apps/web/.env.local /tmp/web-env-local.bak 2>/dev/null
   mv packages/payments-hushh/src/managed /tmp/managed.bak
   PATH="$(dirname "$(command -v node)"):$(dirname "$(command -v pnpm)"):/usr/bin:/bin" \
     VERCEL=1 VERCEL_ENV=preview VERCEL_URL=example.vercel.app CI=1 \
     pnpm --filter @veilcommerce/web build
   rm -rf packages/payments-hushh/src/managed   # the build may have recreated it
   mv /tmp/managed.bak packages/payments-hushh/src/managed && mv .env.bak .env
   mv /tmp/web-env-local.bak apps/web/.env.local 2>/dev/null
   ```

   Expected: one `hushh-sync` warning banner, `next.config: Vercel build, defaulted ...`, build OK.
   The 2026-12-12 spike confirmed this build passes with the API route handler included, that
   `/api/*` responses are byte-identical to a direct `inject()`, and that the route chunk is about
   1.43 MB minified (Turbopack bundles `fastify`, `pino` and `postgres`).

6. **If deployments are paused** (`503 DEPLOYMENT_PAUSED`): the Hobby included usage was exceeded.
   There is no automatic resume; the owner must act in the Vercel dashboard. Check the function
   invocation count for an abuse loop before resuming. Budget alerting is an M6 item.

### 10.2 Neon Postgres

The owner supplied a Neon project (Postgres 18.7) on 2026-12-12. Neon exposes two hostnames for the
same database; which one you use matters:

| Endpoint   | Hostname                     | Used for                                                                     | `.env` key (gitignored)                                        |
| ---------- | ---------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Direct** | without the `-pooler` suffix | Migrations, role provisioning, operator `psql`. Owner login (`neondb_owner`) | `DATABASE_URL_NEON_DIRECT` (owner URL)                         |
| **Pooled** | host ends in `-pooler`       | The application (Vercel function). Restricted login `veilcommerce_api`       | `DATABASE_URL_NEON_API` (what goes into Vercel `DATABASE_URL`) |
| Pooled     | host ends in `-pooler`       | Owner URL over the pooler; kept for reference only, not used by any process  | `DATABASE_URL_NEON`                                            |

Never write a real URL or password into a document, a commit, a ticket or a chat. Connection
strings live only in the gitignored `.env` and in the Vercel project environment.

**Roles.** `neondb_owner` is not a superuser but has CREATEROLE and inherits BYPASSRLS through
`neon_superuser`, so it bypasses RLS like the local compose superuser does: it is for migrations and
provisioning only. The application connects as `veilcommerce_api` (LOGIN NOINHERIT, granted
`veilcommerce_app` only, no BYPASSRLS); persistent processes will connect as `veilcommerce_worker`
(LOGIN NOINHERIT, granted `veilcommerce_service`) once they are deployed. Migration 0001 creates the
two NOLOGIN roles; the login roles are created by the provisioning script below.

**State at 2026-12-12.** Migrations 0000-0004 applied over the direct endpoint in the morning (5
recorded, 16 tables, 24 policies); `veilcommerce_api` created and verified over the pooled endpoint
(see the checks below). Migration 0005 (`accounts_sessions`, ADR-0011) was applied the same day
over the direct endpoint: 6 recorded, 18 tables (`user_credentials`, `sessions` added), the two
SECURITY DEFINER functions `veilcommerce_login_lookup` / `veilcommerce_session_user_id` created with
`SET search_path = public, pg_temp` and EXECUTE granted to `veilcommerce_app`. The API login
(`veilcommerce_api` over the pooled endpoint) was then verified to execute both functions, which is
what register, login and cookie resolution need. Figures and the live gate check go into
`docs/M1_REPORT.md`.

**Run migrations** (direct endpoint, owner URL, from a developer shell; never from Vercel):

```bash
DATABASE_URL=<direct owner url> pnpm db:migrate
```

**Provision the login roles** (idempotent; prints the resulting URLs with the password redacted):

```bash
VEIL_API_DB_PASSWORD=... VEIL_WORKER_DB_PASSWORD=... DATABASE_URL=<direct owner url> \
  pnpm db:provision-roles            # root alias of: pnpm --filter @veilcommerce/db provision-roles
```

Generate each password with `openssl rand -base64 32`. Put the `veilcommerce_api` **pooled** URL
into `.env` as `DATABASE_URL_NEON_API` and into the Vercel project as `DATABASE_URL`. The
`veilcommerce_worker` URL is not needed anywhere until the worker is deployed. The script
(`packages/db/scripts/provision-login-roles.ts`) replaces the one-off commands used on 2026-12-12
and is safe to re-run: an existing role gets its password updated, not recreated.

**RLS boundary checks to repeat after every provisioning or password change**, connected over the
**pooled** endpoint as `veilcommerce_api` (psql or any client):

| Step                                                                                       | Expected                                                                                      |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `SELECT count(*) FROM stores;` (no role switch)                                            | `permission denied` (SQLSTATE 42501)                                                          |
| `BEGIN; SET LOCAL ROLE veilcommerce_app; SELECT count(*) FROM stores; COMMIT;`             | Succeeds (only published rows are visible without a scope: public-read policy)                |
| `BEGIN; SET LOCAL ROLE veilcommerce_app; RESET ROLE; SELECT count(*) FROM stores; COMMIT;` | `permission denied` (42501) again: resetting returns to the restricted login, not to an owner |
| `SET ROLE veilcommerce_service;`                                                           | `permission denied` (the login is not a member)                                               |
| `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;`                | `f`, `f`                                                                                      |

The first four checks were run on Neon over the pooled endpoint on 2026-12-12 with the results
shown; the fifth is the attribute set the role was created with and is what `assertRestrictedLogin`
re-checks at API startup. The `packages/db` integration tests assert the same boundaries.

**Scale to zero.** Neon's free compute suspends after a period of inactivity and resumes on the next
connection; the first query after a suspend takes noticeably longer than a warm query (TODO: measure
on the live deployment and record the figure in `docs/M1_REPORT.md`) and `/api/ready` (2 s probe
timeout) may report the database unavailable for that one probe. This is expected on the free tier; do not "fix" it by adding keep-alive pings from Vercel (they count
against the invocation budget, §10.1 item 6). Pool size is `max: 3` per function instance on Vercel
and 5 elsewhere.

**Rotate the owner password** (required: the owner connection string, with the owner password, was
pasted into a chat on 2026-12-12; rotate once M1 wiring is finished):

1. In the Neon console, reset the password of `neondb_owner` (the role, not the project).
2. Update `DATABASE_URL_NEON_DIRECT` and `DATABASE_URL_NEON` in the gitignored `.env`. Nothing on
   Vercel changes: the owner URL must never be there (if it is, replace it with the
   `veilcommerce_api` pooled URL and redeploy).
3. Re-run the RLS boundary checks above with the `veilcommerce_api` URL to confirm the application
   login was not affected.
4. Record the rotation (what, when, why) in the change log, as §7 requires.

To rotate the **application** login instead, re-run `provision-roles` with a new
`VEIL_API_DB_PASSWORD` (it updates the existing role), update `DATABASE_URL_NEON_API` in `.env` and
`DATABASE_URL` in Vercel, redeploy, and repeat the boundary checks.

**Rules.** The owner URL never goes into Vercel or any deployed process. Migrations run from a
developer shell over the direct endpoint, never from a function. `drizzle-kit push` is not used. The
local compose database (`postgres:17`, §3) remains the default for development and CI; Neon is the
deployed database only.

## 11. Hushh (Pay with Hushh — NIGHT on Midnight testnet)

> TESTNET · NIGHT has no monetary value. Hushh is an unaudited prototype deployed on Midnight
> **preprod**; it is an _additional_ testnet rail (ADR-0009), non-custodial: the merchant owns a Hushh
> passport (`.night` name) and claims with their own key; the platform never holds NIGHT or keys.
> Privacy, stated plainly: tips are unshielded NIGHT, so the buyer's wallet, the amount and the
> merchant's claiming wallet are public and a claim reveals which deposit it spent; the recipient's
> identity is not in the tip. VeilCommerce's server does know which merchant each invoice pays (it chose
> the commitment); it never holds the merchant's keys.

Status at 2026-12-11: adapter + localnet proof done (`docs/spikes/hushh-spike.md`); checkout wiring,
DB-backed merchant settings, status endpoint and worker watcher arrive in M3; the browser island is
built and exercised in headless Chromium (11.6) but a real wallet deposit from a browser and preprod
are not yet verified.

### 11.1 Environment variables (`packages/config`, all documented in `.env.example`)

| Variable                                        | Values / default                                                                | Notes                                                                                                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HUSHH_NETWORK`                                 | `undeployed` (default) \| `preprod`                                             | `preview` is refused (Hushh is not deployed there); anything containing `mainnet` is refused unconditionally                                                  |
| `HUSHH_INDEXER_URL`, `HUSHH_INDEXER_WS_URL`     | `http://localhost:8088/api/v4/graphql`, `ws://localhost:8088/api/v4/graphql/ws` | **Server-only, redacted.** On preprod they carry the Blockfrost `?project_id=`; never mirror them to `NEXT_PUBLIC_*`                                          |
| `HUSHH_VAULT_ADDRESS`, `HUSHH_REGISTRY_ADDRESS` | empty = vendored addresses for `HUSHH_NETWORK`; 64-hex to override              | **Required for a local deploy** (upstream's `undeployed` addresses are only valid for their own chain); leave empty on preprod                                |
| `HUSHH_INVOICE_TTL_SECONDS`                     | 1800 (60..86400)                                                                | Invoice expiry; the worker polls until then                                                                                                                   |
| `NEXT_PUBLIC_HUSHH_NETWORK`                     | same enum as `HUSHH_NETWORK`                                                    | The island refuses a wallet on any other network                                                                                                              |
| `NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE`              | `/hushh/zk`                                                                     | Where the compiled Hushh zk assets (prover keys, zkir) are served from for browser proving                                                                    |
| `PAYMENT_PROVIDER=hushh`                        | –                                                                               | Non-simulation provider: in `APP_ENV=production` it needs `ALLOW_PRODUCTION_PAYMENTS=true` like any live provider, and the network enum still forbids mainnet |

### 11.2 Compile (second Compact toolchain, side by side)

```sh
compact update --no-set-default 0.36.1                        # installs 0.36.1 WITHOUT changing the default (0.37.0, ADR-0008)
compact compile +0.36.1 --version                             # expect 0.36.1
pnpm --filter @veilcommerce/payments-hushh compile            # compact compile +0.36.1 --skip-zk -> packages/payments-hushh/src/managed (gitignored)
pnpm --filter @veilcommerce/payments-hushh compile:zk         # + prover/verifier keys (registry link_* keys ~4 MB each; needed for the e2e only)
pnpm --filter @veilcommerce/payments-hushh test               # compiles (--skip-zk) then vitest: 16 files / 214 tests incl. compat vectors
```

Order does not matter: every `--skip-zk` pass (`compile`, `test`, `typecheck`, `build`) **keeps** a
fresh keyed build instead of overwriting it. `scripts/compile.mjs` records each contract's source
SHA-256, toolchain and key presence in `src/managed/<contract>/BUILD.json` and only recompiles when
the source or toolchain changed (then the stale keys are dropped with a loud NOTE naming `compile:zk`).
`src/managed/TOOLCHAIN.txt` lists per contract `with keys` / `skip-zk` (`(kept)` when reused);
`e2e:local` and `build:island` run the full compile themselves when keys are missing.

`scripts/compile.mjs` runs `compact update --no-set-default 0.36.1` itself the first time the
toolchain is missing (a network download; CI installs both toolchains up front through
`.github/actions/setup-compact`, 0.37.0 as default and 0.36.1 with `--no-set-default`). Without the
Compact CLI the package prints a SKIPPED banner like `contracts/` (`--optional`); `CI=true` or
`VEIL_REQUIRE_COMPACT=1` make it fail. Never change the default toolchain for Hushh, and never import
this package's compiled modules from a package on `compact-runtime` 0.22.0 (`checkRuntimeVersion`
throws).

### 11.3 Localnet end-to-end (real proofs; ~2 GB RAM for three containers, ~3 min)

```sh
pnpm --filter @veilcommerce/payments-hushh e2e:env:up        # node 2.1.101 + proof server 9.0.2, wait for block >= 2, then indexer 4.4.101
pnpm --filter @veilcommerce/payments-hushh e2e:local         # deploy registry + vault, merchant passport, invoice, deposit, settle, partial, claim, recovery
pnpm --filter @veilcommerce/payments-hushh e2e:env:down      # docker compose down -v (always; frees RAM and the key cache)
```

Ports `127.0.0.1:9944 / :8088 / :6300`, compose project `veilcommerce-hushh-localnet`; the indexer
secret is generated into the gitignored `e2e/.env.localnet`. The genesis seed `00…01` is public dev
material. Expected: `ALL CHECKS PASSED`, exit 0, 25 checks; the 2026-12-11 run is pasted verbatim in
`docs/spikes/hushh-spike.md` §3 (source file `e2e/evidence/localnet-run-2026-12-11.log`; the root
`.gitignore` carries an explicit exception so evidence logs under `e2e/evidence/` are committed while
every other `*.log` stays ignored). The localnet e2e is a **manual** step: CI never starts Docker
images for it (see `.github/workflows/ci.yml`). Do not run it while
`contracts/purchase-entitlement`'s `compose.midnight.yml` network profile is up (same ports).

### 11.4 Merchant onboarding on preprod (after owner approval, RUNBOOK §0)

1. The merchant claims a passport (a `.night` name) in the Hushh app on **preprod**
   (https://hushh.accuracy.wtf) with a passkey or passphrase. The platform never sees the passport
   secret. They need a Midnight wallet (Lace or 1AM) on preprod holding some tNIGHT and DUST to pay the
   `register_name` fee.
2. In the store's payment settings (M3 UI; today `settlement_config` on `payment_accounts`) they enter
   the recipient — the `.night` name (or a linked `@handle` / email) — and the rate
   `nightPerCurrencyUnit` as a decimal string ("NIGHT per 1.00 of the store currency", for example
   `"1"` or `"0.25"`). Amounts are rounded **up** to the NIGHT base unit (6 dp) and refused above
   `Uint<64>`.
3. The server resolves the recipient in the `night_registry` at every invoice; if it is not registered
   the invoice fails with `PAYMENT_RECIPIENT_UNRESOLVED` (422).
4. **Do not rotate passport keys (`update_keys`) while invoices are open**: commitments are bound to
   the `tipPk` current at invoice time. Keep the old key until all tips are claimed.
5. Claims: the merchant opens the Hushh app inbox, sees the tips and claims each one (one transaction
   per tip, DUST fee) to their own wallet.

### 11.5 Buyer requirements

- A Midnight DApp-connector wallet (Lace `io.lace.wallet`, or 1AM) on the **same network** as the
  invoice (`preprod` for the deployed Hushh; `undeployed` only for local runs). The island refuses a
  mismatch.
- **tNIGHT for the invoice amount _and_ DUST for the fee.** Fees are never taken from the NIGHT amount
  (the localnet run shows exact amounts moving).
- Proving: 1AM proves inside the wallet; Lace needs a proof server (`localhost:6300`) or the connector's
  `getProvingProvider()`. The island serves the Hushh zk assets from `NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE`.
- The buyer sees the testnet label, the privacy statement, the exact amount and the expiry. Paying a
  different amount, or after expiry, creates an **exception** (see 11.7) and a new attempt is needed.

### 11.6 Developer preview route `/dev/hushh-pay` (local only)

The web app's developer preview page `/dev/hushh-pay` (`apps/web/app/dev/hushh-pay/page.tsx`) mounts
the Hushh checkout island against hand-supplied pay instructions so the wallet flow can be exercised
without the M3 checkout. It is a **local development aid**: never link it from a storefront, never
deploy it, and never point it at a network other than `NEXT_PUBLIC_HUSHH_NETWORK`. It shows the
DEVELOPER PREVIEW badge, the testnet label and the privacy statement like every other Hushh surface.

Gate (`apps/web/lib/dev-routes.ts`, `isDeveloperRouteEnabled`): the page answers 404 (`notFound()`)
unless the build-time `NEXT_PUBLIC_APP_ENV` is `local` **and** the server's `APP_ENV` is `local` or
unset. A sandbox or production deployment therefore never serves it, even from a build made with a
local public env. The island bundle itself is published by `pnpm --filter @veilcommerce/web hushh:sync`
(run automatically as `predev` / `prebuild`) into the gitignored `apps/web/public/hushh/`
(`hushh-pay.js` + WASM assets + `zk/hushh_vault` prover keys, about 25 MB); `HUSHH_SYNC=skip` bypasses
it when iterating on unrelated pages, and the page then reports the bundle as unavailable. The
report-only CSP adds `'wasm-unsafe-eval'` (and the localnet indexer / proof-server `connect-src`) for
this route only (`apps/web/next.config.ts`). Verified in headless Chromium (Playwright,
`apps/web/e2e/hushh-pay.spec.ts`): the island mounts from the sample JSON, the WASM pure circuit
re-verifies the commitment, tampered mainnet instructions are refused, and the flow stops at "No
Midnight wallet detected" (no wallet extension in CI). A real Lace / 1AM deposit from the browser has
not been exercised yet (`docs/HUSHH_REPORT.md`).

### 11.7 When an invoice shows `exception`

`inspectInvoice(accountRef, handle)` returns the classification reason:

| Reason    | Meaning                                                  | What to do                                                                                                                                                                                                                                     |
| --------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `partial` | Buyer deposited less than the quote under the commitment | The commitment is spent ("invoice burnt"). Do not fulfil. The merchant can still claim the partial amount from the inbox; the buyer needs a **new** payment attempt (fresh `rho`) for the full price; refund the partial out of band if agreed |
| `excess`  | Buyer deposited more than the quote                      | Do not fulfil automatically; operator review (plan §6). The merchant claims the full deposit and settles the difference out of band                                                                                                            |
| `late`    | Exact amount **first observed** at or after `expiresAt`  | Operator decides whether to fulfil (the goods and the funds both exist). Before deciding, check `payment_attempts.first_observed_at`: if the tip was first seen before expiry the attempt is `settled`, not late (see below)                   |

**Lateness is judged at first observation, not at deposit time.** The chain state has no deposit
timestamp, so a stateless `getInvoice` can only use the time of the read. Two mechanisms keep that
honest: (1) the `InvoiceWatcher` never lets its backoff straddle `expiresAt`; its last two polls are
at `expiresAt - finalLookMs` (default 1 s) and at `expiresAt`, so only a deposit indexed in that
final second (plus indexer lag) can be misjudged; (2) the worker (M3) must persist the `fetchedAt` of
the first poll that returned `received` as `first_observed_at` and pass it back as
`getInvoice(accountRef, handle, { firstObservedAt })` on every later read. A read without the hint of
an already-settled invoice after expiry returns `exception/late`; the stored state is authoritative
and `PAYMENT_TRANSITIONS.settled = []` ignores the regression. **Dashboards show the stored state**
and call `inspectInvoice` only with the stored `firstObservedAt`; never re-classify live without it.
A worker outage spanning the expiry moment is the one case that still needs the operator (the
`late` row above).

**Late-deposit grace (`lateGraceMs`, default 120 s).** A buyer whose wallet is still proving or
submitting at `expiresAt` (18–20 s proofs on localnet, plus indexer lag) lands the deposit under a
commitment the store has already seen expire. `getInvoice` therefore reports an absent tip at or after
expiry as `expired` with `final: false` until `expiresAt + lateGraceMs`, and the `InvoiceWatcher`
keeps polling through that window (its backoff is clamped so the last poll lands exactly at the end of
the grace). A deposit observed inside the window becomes `exception/late` (row above) instead of being
silently left behind; after the window `expired` is final. The adapter and the watcher must be given
the same `lateGraceMs`. A deposit landing even later is still claimable by the merchant from the inbox,
but nothing polls for it any more: **M3/M4 must run a reconciliation pass** that re-reads `expired`
Hushh attempts (for example once an hour for 24 h) with `inspectInvoice` and raises an `exception`
when a tip is found. Until that pass exists, the merchant inbox is the source of truth for anything
that arrives after the grace.

**Settlement policy (`HUSHH_SETTLEMENT_POLICY`).** A tip present in the indexer's latest contract
state counts as final: `settled` is reported on the first poll that sees the exact amount. This is an
assumption not yet checked against the Midnight finality documentation (THREAT_MODEL T27); before any
public-network use, read it and decide whether the worker adds a confirmation delay. The policy name
is the search key for that decision in the code (`classify.ts` header), ADR-0009 and the Hushh report.

Never set `settled` by hand from a buyer's screenshot or tx id; re-poll (`poke()`) and let the
classification decide. A tip the merchant cannot find in the Hushh inbox (malformed ciphertext) is
recovered with the attempt's `provider_data.rhoHex` + the merchant's passport `tipKey`:
`hushh.claim({ rho }, keys.tipKey, address)` (verified on localnet). `rho` alone cannot claim, but
treat `provider_data` as sensitive anyway: never log or expose it.

## 12. Object storage for private assets (M2, ADR-0012)

Merchant files are the one thing in this system that is neither a row nor recomputable. They are
reached only through the storage **port** (`packages/storage`); no other package may import an S3
client or build an object URL, and the port has **no public-URL getter at all** — signed downloads
are M4 work, behind the entitlement check.

### 12.1 Pick a driver

| Driver   | Where bytes live                                        | Durable | Allowed where                              |
| -------- | ------------------------------------------------------- | ------- | ------------------------------------------ |
| `fs`     | `STORAGE_FS_ROOT` (default `.veilcommerce/assets`, gitignored); the browser PUTs to the API's own dev sink route | No  | `APP_ENV=local` / `NODE_ENV=test` only |
| `memory` | the process                                             | No      | tests                                      |
| `s3`     | any S3-compatible endpoint; the browser PUTs straight to a presigned URL | Yes | everywhere, and the ONLY driver a deployment may use |

`fs` is the default so a fresh clone has working uploads with no cloud account. `buildServer()`
**refuses to start** with `fs` or `memory` when `APP_ENV` is anything but `local` and `NODE_ENV` is
not `test`: a function's disk is ephemeral, so the alternative is losing merchant files at the next
cold start and finding out from the merchant.

### 12.2 Local: the dev sink (`fs`)

Nothing to install. `.env` needs `STORAGE_DRIVER=fs` and a sink key of your own:

```bash
openssl rand -hex 32   # paste into STORAGE_SINK_SECRET in .env (gitignored)
```

The key is the HMAC for `PUT /v1/uploads/:token`. **Never keep the `.env.example` placeholder**: it
is public, and anyone with it can forge a sink token against a clone that still uses it. Bytes go
through the API process, so the sink is capped at `MAX_SINK_UPLOAD_BYTES` (1 MiB) — Next's body
limit and the ADR-0010 bridge sit in front of it. A 50 MiB product file therefore needs `s3`.

### 12.3 Local: MinIO (`s3`, exercises the real path)

`infra/docker-compose.yml` carries a MinIO service behind a profile, so it does not start with the
everyday `up -d`:

```bash
docker compose -f infra/docker-compose.yml --profile storage up -d
STORAGE_DRIVER=s3 R2_ENDPOINT=http://127.0.0.1:9000 R2_BUCKET=veilcommerce-assets-local \
  R2_ACCESS_KEY_ID=veilcommerce R2_SECRET_ACCESS_KEY=veilcommerce-dev-only \
  R2_REGION=us-east-1 pnpm dev
```

The bucket is created private by the service itself; confirm with an unsigned read, which must be
refused:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9000/veilcommerce-assets-local/   # 403
```

The credentials above are dev-only (compose header). The image is Bitnami's archived MinIO build,
pinned by digest, because `minio/minio` and `minio/mc` are no longer anonymously pullable from
Docker Hub (the manifest answers `401 UNAUTHORIZED`); the compose header has the volume-reset
recipe if you still have a `minio-data` volume from the old image.

### 12.4 Cloudflare R2 (sandbox and production)

Free tier at the time of ADR-0012 (2026-12-14 — **re-check before relying on it**): 10 GB stored,
1 M class-A and 10 M class-B operations a month, no egress fee. That fits plan §13.

1. Create a bucket per environment (`veilcommerce-assets-sandbox`, `veilcommerce-assets-prod`).
   **Leave public access off and attach no custom domain**: nothing in the product needs the bucket
   to be reachable without a signature, and a public bucket would hand out every merchant's files.
2. Create an **API token scoped to that one bucket** with object read + write. Not an account-wide
   token: the blast radius of a leak is the whole point of the scoping.
3. Set `R2_ENDPOINT` (`https://<account-id>.r2.cloudflarestorage.com`), `R2_BUCKET`,
   `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `STORAGE_DRIVER=s3` in the Vercel project (§10.1),
   never in the repository. `R2_REGION` stays `auto`.
4. Rotation is §7.3. Lifecycle rules are optional; note that a rule deleting old objects would
   orphan `product_assets` rows, so do not add one before the M6 reconciliation job.

### 12.5 What the key layout guarantees

Objects are keyed `stores/<storeId>/products/<productId>/<assetId>/<version>/<sanitised-name>`, so
every object carries its tenant in its path and a listing is per-store by construction. The version
segment means an upload never overwrites a previous file — a re-upload is a new version, and the
old one stays until it is explicitly deleted. Keys and content hashes are **handles on the object**,
so they are redacted from logs and never reach a public DTO.

### 12.6 Verification, not scanning

`complete` re-reads the stored bytes and checks them: size against the intent's ceiling, SHA-256
(persisted), and the file signature against the declared content type. A failure **deletes the
object** and leaves a `quarantined` row carrying a machine-readable reason, which the merchant sees
in plain language; only a `verified` asset can be published. There is **no malware scanning** in the
MVP (M6). A signature-correct PDF carrying a malicious payload is accepted and stored, and from M4
would be delivered to buyers — that is a known, recorded consequence of ADR-0012, not an oversight.

## 13. Privacy credentials (M5): how to test locally

Everything below runs on your own machine. Nothing here touches a public Midnight network, and the
devnet uses the public genesis seed, which must never be used for real funds.

### 13.1 What runs where

| Check                                              | Needs                                                  | Command                                                                                                                              |
| -------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Unit, component and API tests                      | nothing extra (API integration tests use local Postgres, §4) | `pnpm turbo run test --filter='!./contracts/*' --filter='!@veilcommerce/payments-hushh'`                                             |
| Contract simulation tests                          | Compact CLI 0.37.0 (`pnpm contracts:compile`)          | `pnpm contracts:test`                                                                                                                 |
| Full ZK compile (proving keys)                     | Compact CLI                                            | `node contracts/purchase-entitlement/scripts/compile.mjs`                                                                            |
| Local devnet (node, indexer, proof server)         | Docker, about 2 GB RAM free                            | `pnpm --filter @veilcommerce/contracts-purchase-entitlement run env:up` (stop: `env:down`)                                            |
| Chain integration (real devnet)                    | devnet from above                                      | `MIDNIGHT_INTEGRATION=1 pnpm --filter @veilcommerce/midnight exec vitest run src/chain/chain.integration.test.ts`                    |
| Full lifecycle on devnet (API, worker, issuer, holder proof) | devnet from above | `MIDNIGHT_INTEGRATION=1 pnpm --filter @veilcommerce/worker exec vitest run src/jobs/credential-lifecycle` |
| Contract regression on devnet                      | devnet from above                                      | `pnpm --filter @veilcommerce/contracts-purchase-entitlement run e2e:onchain`                                                          |
| Deploy to the devnet and write the manifest        | devnet, env vars below                                 | `MIDNIGHT_NETWORK_ID=undeployed MIDNIGHT_ISSUER_SECRET_HEX=<64 hex> MIDNIGHT_PRIVATE_STATE_PASSWORD=<16+ chars> pnpm --filter @veilcommerce/midnight run deploy:purchase-entitlement` |
| Browser e2e (credential panel is route-stubbed)    | Playwright Chromium                                    | `pnpm --filter @veilcommerce/web exec playwright install chromium` then `pnpm --filter @veilcommerce/web run e2e`                    |
| Manual check in a browser                          | `pnpm dev`                                             | open `/dev/credential-panel`, then a published order at `/s/<slug>/orders/<orderId>`                                                  |

### 13.2 Devnet lifecycle

1. `pnpm --filter @veilcommerce/contracts-purchase-entitlement run env:up` (waits for health).
2. Deploy with the command in §13.1. It rewrites `docs/deployments/purchase-entitlement.undeployed.json`.
   Commit the manifest only after the contract source is committed, or it will say `sourceDirty`.
3. Run the chain integration test (§13.1).
3a. The lifecycle test (`credential-lifecycle.devnet.integration.test.ts`) deploys its own contract, so it
    needs only the devnet. Its issuer wallet is the public genesis seed through `devnet-genesis://undeployed`,
    which is refused on every other network. It takes several minutes, mostly proof generation.
4. `pnpm --filter @veilcommerce/contracts-purchase-entitlement run env:down`.

**Reset the devnet when a run fails for money reasons.** The genesis wallet's DUST is spent by every
run, and once it is exhausted you see `Wallet.InsufficientFunds: … declined the remaining … dust
coin(s)`. Fix it with a clean volume:
`docker compose -f contracts/purchase-entitlement/compose.midnight.yml --profile network down -v`,
then `env:up` again.

**Private-state store and password.** The lifecycle test uses one fixed devnet-only password, because the
issuer's store persists between runs. The deploy and the chain tests keep private state in a local
LevelDB store under `packages/midnight/midnight-level-db` (gitignored). It is locked to the password
it was created with. If you see `The password does not match this store`, delete that directory after
a devnet reset. Never reuse it with another network.

### 13.3 Proving keys and the ZK manifest

`compiler/contract-manifest.json` must certify every file in `keys/`. A compile with `--skip-zk`
rewrites the manifest without the keys, and the ZK provider then refuses them with
`ZkArtifactIntegrityError`. `compile.mjs` now upgrades `--skip-zk` to a full compile when `keys/`
exists, so `pnpm contracts:test` keeps working. If you see the error anyway, run
`node contracts/purchase-entitlement/scripts/compile.mjs` once to regenerate the keys and the manifest.

### 13.4 The buyer flow (what the browser does)

- The island (`packages/midnight-credentials`, published to `apps/web/public/credentials/` by
  `credentials:sync`, which runs in `predev` and `prebuild`) creates a holder secret and salt, stored
  in the browser's localStorage under `veilcommerce:credential:v1:<entitlementId>`.
- **Wallet-derived openings (M6):** if a DApp Connector 4.x wallet is installed, the panel offers
  "Claim with <wallet>": the wallet signs `veilcommerce:wallet-holder:v1|<network>|<scope>|<entitlement>`
  twice (the second signature checks determinism) and the secret/salt are HKDF-derived from the
  signature, which never leaves the browser. Such a credential survives cleared site data: the error
  panel offers "Restore with <wallet>", re-derives the opening and checks it reproduces the claimed
  commitment (exposed in the descriptor) before storing it. A wallet that randomizes signatures or
  lacks `signData` is refused with explicit copy and the device claim stays available. Device-generated
  (no-wallet) credentials are still lost with site data.
- `POST …/credential-claim-challenges` first: the island fetches a server-issued one-time nonce
  (10-minute TTL, single-use) and the claim signature covers it (`claimMessage` v2, THREAT_MODEL T11),
  so a captured claim request cannot be replayed. Minting also purges the entitlement's spent and
  expired nonces (the only cleanup this table has), so its size is bounded by one TTL window.
- `POST …/credential-claim` binds the commitment and an ed25519 holder key. The first valid claim wins;
  a different claim later gets 409; a spent or expired nonce is a 400 the panel reports as "claim code
  already used or expired — claim again", distinct from a rejected device signature. Read
  `docs/THREAT_MODEL.md` T11 before testing the claim flow with real data.
- Rate limits (M6, T19): the claim and both challenge-creation POSTs allow 10/min per client IP
  (downloads 30/min). `NODE_ENV=test` relaxes them for the integration suites.
- `POST …/credential-challenges` issues a challenge with a 15-minute deadline. The buyer proves with a
  Lace DApp connector, which is **not verified** (no wallet in CI or on this machine). Until that is done,
  `prove` is exercised only by the Node path (`chain.integration.test.ts`, `e2e:onchain`).
- `GET …/credential-challenges/:id` reports `verified` only after the indexer shows the proof record on
  chain. An indexer outage returns 503 and leaves the challenge `issued`, so the status is never wrong in
  either direction.

### 13.5 Known limits you should expect

- Preview and mainnet are not deployed. Setting `MIDNIGHT_NETWORK_ID=mainnet` is refused by design (T8).
- The Node version used for every M5 check was 26.x. `classic-level` (needed by the issuer's private
  state) builds from source there; if `pnpm install` cannot find a prebuilt binary, run
  `pnpm rebuild classic-level`.
- The browser test cannot reach a wallet, so the DApp-connector proof path has no automated coverage.
