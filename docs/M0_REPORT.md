# M0 report: foundation and spikes

Date: 2026-12-10 (integration pass; §2 refreshed after verification round 2 the same day). Plan
reference: `docs/BUILD_MVP_PLAN.md` §8 (M0 scope and gate), §13 (this report is required before M1).
Everything below was executed on the development machine (Linux, Node 26, pnpm 12.4.2, Docker
Compose v2); counts are copied from the tool output of the most recent run named in each row.

Legend: **VERIFIED** = run here with the stated result. **NOT DONE** = stated reason.
**NOT RE-RUN** = verified in the integration pass, inputs unchanged since, not executed again in round 2.

## 1. What M0 delivered

### Repository (pnpm workspace, Turborepo, 13 packages)

| Path                             | Package                                        | State at M0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`                       | `@veilcommerce/web`                            | Next.js 16.5.1 App Router + Tailwind v4 shell: landing with the "provisional name · pre-alpha · testnet only" badge, trust-boundary copy, `/pricing` hypothesis (labelled not implemented), honest M1 placeholders for `/register`, `/login`, `/dashboard`, `/admin`, cookie-based dark mode, security headers (CSP report-only), validated `NEXT_PUBLIC_*` env                                                                                                                                                                                                                                                                         |
| `apps/api`                       | `@veilcommerce/api`                            | Fastify 5 skeleton: env validation before any socket, pino redaction, request ids, helmet/CORS/rate limit/under-pressure, zod type provider, loopback bind by default (`API_BIND_HOST`), `/health`, `/ready` (PostgreSQL + Redis probes), `/v1/meta`, webhook raw-body scope. All other plan §5 routes answer the standard `404` envelope; `routes.md` is the contract                                                                                                                                                                                                                                                                  |
| `apps/worker`                    | `@veilcommerce/worker`                         | BullMQ 6 skeleton: `OutboxPoller` over `OutboxStore`/`QueuePort` ports, labelled in-memory simulation ports, `BullmqQueue`, three named queues with zod payload schemas (ids only), deterministic dedupe job ids, capped backoff, graceful drain. Processors acknowledge only (M4)                                                                                                                                                                                                                                                                                                                                                      |
| `apps/privacy-issuer`            | `@veilcommerce/privacy-issuer`                 | Fastify 5 skeleton: `loadIssuerEnv` (secret _reference_ only, unconditional mainnet refusal), loopback bind, `/health`, constant-time token guard on `/v1/issuer/info`, `NotConfiguredSigner` with the key-isolation policy documented                                                                                                                                                                                                                                                                                                                                                                                                  |
| `packages/config`                | `@veilcommerce/config`                         | Shared `tsconfig.base.json`; zod env schema (`loadServerEnv`, `loadPublicEnv`, `SERVER_ONLY_KEYS`, `redactServerEnv`, `TRUST_PROXY`) and the production-money guard (mainnet refused unconditionally; live provider / fake-in-prod refused unless `APP_ENV=production` and `ALLOW_PRODUCTION_PAYMENTS=true`)                                                                                                                                                                                                                                                                                                                            |
| `packages/shared`                | `@veilcommerce/shared`                         | Error codes + `AppError`, `Result`, zod primitives (uuid, slug with reserved list, email, currency, idempotency key), bigint minor-unit money, order/payment/credential/refund state machines                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `packages/commerce`              | `@veilcommerce/commerce`                       | `computeCartTotal` with exact bigint arithmetic and tenant/publish/currency checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `packages/payments`              | `@veilcommerce/payments`                       | `PaymentAdapter` interface and normalised invoice/event types; no adapters (M3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `packages/db`                    | `@veilcommerce/db`                             | Drizzle schema for the 16 plan §4 tables (uuid PKs, timestamptz, bigint minor units, composite `(id, store_id)` FKs, CHECKs incl. no-mainnet), migrations `0000_init.sql` + hand-written `0001_rls_tenant_roles.sql` (roles, store policies) + `0002_rls_identity_public_read.sql` (identity policies, public published-store read, org-member store read) + `0003_rls_store_writes_by_role.sql` (store insert/update/delete reserved for membership role owner/admin or the org owner), `withStoreScope`/`withUserScope`/`withPublicScope`/`withServiceScope`, repositories, `migrate.ts`, idempotent `seed.ts` (DEMO/SEED DATA label) |
| `packages/ui`                    | `@veilcommerce/ui`                             | Design system: oklch light/dark tokens, semantic roles, one radius knob, Button/Input/Label/Textarea/Card/Badge/Alert/Table/Skeleton/Separator/StatusPill (state maps exhaustiveness-checked against `@veilcommerce/shared`), loud `simulation`/`testnet` badge variants                                                                                                                                                                                                                                                                                                                                                                |
| `packages/midnight`              | `@veilcommerce/midnight`                       | Pinned toolchain tuple, `parseNetworkId`/`networkIdFromEnv` (refuse any id containing `mainnet`), `midnightConfigFromEnv`, endpoint presets for `undeployed` and `preview`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `contracts/purchase-entitlement` | `@veilcommerce/contracts-purchase-entitlement` | `hello-world.compact` (official counter) and `purchase-entitlement.compact` (issuer-gated commitment set with challenge-bound nullifiers), compile script pinned to Compact toolchain 0.37.0, simulation harness, opt-in real proof test, `compose.midnight.yml` (proof server; node + indexer behind a profile)                                                                                                                                                                                                                                                                                                                        |
| `infra/docker-compose.yml`       | –                                              | PostgreSQL 17 + Redis 7, healthchecks, named volumes, `127.0.0.1`-bound parametrised ports, dev-only credentials matching `.env.example`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `.github/`                       | –                                              | `ci.yml` (format, lint, typecheck, test with Postgres + Redis services, migrate, seed twice, build, boot smoke of the built node apps; separate `next build`, Compact and Playwright jobs; third-party actions pinned to commit SHAs), `dependabot.yml` (npm + github-actions). **Never executed on GitHub Actions yet** (no remote), see §5                                                                                                                                                                                                                                                                                            |
| `docs/`                          | –                                              | Plan copy, THREAT_MODEL, RUNBOOK, ADR 0000–0008, `spikes/midnight-research.md`, `spikes/midnight-spike.md`, `spikes/payment-provider-spike.md`, this report                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Conventions: `@veilcommerce/*` libraries are consumed as TypeScript source (`exports -> ./src/index.ts`),
TypeScript strict + `verbatimModuleSyntax`, NodeNext resolution with explicit `.js` extensions in node
packages, single root ESLint flat config, Prettier, Vitest, exact dependency pins. The toolchain tuple is
in `docs/spikes/midnight-research.md` (ADR-0008). Node apps (`api`, `worker`, `privacy-issuer`) are run
from source with `tsx` in `dev`; their `build` bundles the workspace libraries into `dist/index.js`
with esbuild (`scripts/bundle-node-app.mjs`) and `start` runs that file with plain `node`.

## 2. Verification (all VERIFIED unless marked; re-run after round 2 on 2026-12-10)

Infra: `docker compose -f infra/docker-compose.yml down -v && up -d --wait` → `veilcommerce-postgres-1`
and `veilcommerce-redis-1` healthy on 127.0.0.1:5432 / :6379 (left running for verifiers).

| Command                                                            | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                   | lockfile consistent with all 13 manifests after the round-2 additions (`esbuild` dev dependency for the three node apps; `drizzle-orm` + `postgres` declared by `apps/api`)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm lint`                                                        | turbo 19/19 tasks (12 `eslint .` + 7 library builds pulled in by `^build`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pnpm typecheck`                                                   | turbo 19/19 tasks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `pnpm test` (Postgres + Redis up, Compact CLI installed)           | turbo 19/19 tasks, **256 tests passed, 0 skipped**: config 19, shared 47, commerce 7, payments 2, ui 35, db 14 (throw-away database: migrate from scratch + rerun, seed twice, RLS isolation incl. role-based store writes), midnight 13, contracts 24, web 26, worker 22 (incl. real-Redis dedupe), api 28 (incl. live Postgres/Redis readiness and the production error envelope), issuer 19. _This count holds only with the compose services running and the Compact CLI installed: without them the db/api/worker integration suites skip loudly (and fail under `CI=true`) and the contracts package skips (see §7)._ |
| `pnpm db:migrate` (fresh database)                                 | `ok - 4 migration(s) recorded` (`0000_init`, `0001_rls_tenant_roles`, `0002_rls_identity_public_read`, `0003_rls_store_writes_by_role`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `pnpm db:seed` ×2                                                  | both runs `ok { users: 1, organizations: 1, stores: 2, products: 2, productAssets: 1 }` (idempotent)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `pnpm contracts:compile`                                           | both contracts compiled with toolchain 0.37.0 (`--skip-zk`, ~0.6–0.8 s each)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `pnpm contracts:test`                                              | 2 files, 24 tests passed (compact-runtime simulation on real compiled artifacts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pnpm build` of libraries + node apps (the CI `checks` step)       | 7 library `tsc` builds + 3 esbuild bundles (`apps/{api,worker,privacy-issuer}/dist/index.js`, workspace libraries inlined, third-party packages external)                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `pnpm build` of `apps/web` (`--concurrency=1`, 2 GB heap)          | **NOT RE-RUN** in round 2 (apps/web unchanged; its unit tests pass). Integration pass: `next build` (Turbopack) compiled, 7 dynamic routes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pnpm --filter @veilcommerce/web exec playwright install chromium` | Chromium 1255 + ffmpeg downloaded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `pnpm test:e2e` (against a production `next start`)                | **NOT RE-RUN** in round 2. Integration pass: 8/8 Playwright tests passed (badge text, trust boundary, pricing label, four M1 placeholders, security-header baseline)                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `pnpm format:check`                                                | "All matched files use Prettier code style"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Boot smoke, `node apps/api/dist/index.js` (the built artefact)     | listens on `http://127.0.0.1:4000` only (`API_BIND_HOST` default; previously `0.0.0.0` and five interfaces); `/health` 200, `/ready` 200, `/v1/meta` `{ environment: "local", midnightNetworkId: "undeployed", simulation: true }`, unknown routes → 404 envelope with `requestId`; exit 0 on SIGTERM; no credentials in logs                                                                                                                                                                                                                                                                                               |
| Boot smoke, `node apps/privacy-issuer/dist/index.js`               | `/health` 200 (`issuerKeyLoaded: false`); with the `.env.example` copy (token empty) `/v1/issuer/info` → **503 locked**, as documented. Integration pass with a generated `ISSUER_INTERNAL_TOKEN` in `.env`: without header 401, with header 200 `{ status: "not_configured", keyRef: "local-dev://***lder", capabilities: all false }`; exit 0 on SIGTERM                                                                                                                                                                                                                                                                  |
| Boot smoke, `node apps/worker/dist/index.js`                       | connects to Redis, logs `worker started (M0 skeleton: processors acknowledge only)`, `worker stopped cleanly` on SIGTERM, exit 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pnpm dev` (turbo, all four apps)                                  | **NOT RE-RUN** in round 2 (`dev` scripts unchanged). Integration pass: web :3000, api :4000, issuer :4100 answering 200 and worker started 11 s after launch; process group stopped cleanly                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Fixed during integration (root causes, no test weakened):

1. `apps/worker/src/outbox/redis.integration.test.ts` had never run against a real Redis; its test
   body passed but `afterAll` failed with "Connection is closed" because the test quit the shared
   ioredis connection before `queue.obliterate()`. Teardown order fixed (obliterate, close queue, then
   quit).
2. `next build` failed with 14 Turbopack "module not found" errors: Turbopack applies TypeScript's
   `.js -> .ts` extension rewrite only when the project tsconfig uses `moduleResolution` node16/nodenext,
   and `apps/web` uses `Bundler`. Forcing NodeNext on `apps/web` is not viable (Next ships no `exports`
   map, so `next/link` and `next/headers` do not resolve in an ESM package). Fix: `apps/web/tsconfig.turbopack.json`
   (extends `tsconfig.json`, NodeNext) referenced via `typescript.tsconfigPath`; Next's inline type check
   is disabled because `pnpm typecheck` (Bundler) is the gate and runs first in CI.
3. `turbo.json` build outputs for the contracts package corrected to `src/managed/**`.
4. `.env.example`: `ISSUER_INTERNAL_TOKEN` (left empty since verification round 1, see §7),
   `ISSUER_BIND_HOST` (also typed in `packages/config` `serverEnvSchema`, token in
   `SERVER_ONLY_KEYS`), indexer URLs moved to `/api/v4/graphql` (indexer 4.4.x), compose port knobs
   documented, note that the M3 provider is pending ADR-0007.
5. `pnpm-workspace.yaml` `verifyDepsBeforeRun: warn` (pnpm 12 had silently re-installed and rewritten
   the lockfile while agents ran `pnpm run`); `.prettierignore` covers `packages/db/drizzle/meta`,
   `docs/BUILD_MVP_PLAN.md`, `apps/web/next-env.d.ts`; `.gitignore` covers `**/managed/`,
   `midnight-level-db/`, `.wallet-state/`; `agentRules: false` so `next dev` stops writing `AGENTS.md`.
6. CI: `pnpm format:check` added, `db:seed` run twice after `db:migrate`, stale "placeholder" comment removed.
7. README, RUNBOOK, CONTRIBUTING and `docs/README.md` aligned with the actual scripts, endpoints and
   responses (api answers 404, not 501; health payloads; e2e prerequisites; tsconfig split).

## 3. Feasibility finding 1: payment provider (plan §2 / M0 gate)

Source: `docs/ADRs/0007-payment-provider-selection.md` (status: **Proposed, needs human confirmation**)
and `docs/spikes/payment-provider-spike.md`.

- The plan's named candidate does not fit as written. **Coinbase Commerce** (self-custodial, global)
  shuts down 2026-03-31; **Coinbase Business** is custodial and limited to US/Singapore entities after
  KYB; **CDP Payment Acceptance** is enterprise-only (sales + roughly one month of due diligence,
  sandbox gated on onboarding) and would make VeilCommerce the PSP of record.
- **Recommended M3 primary: Request Network API on Sepolia** (`provider = "request-network"`):
  non-custodial by construction (payer wallet → merchant payee), self-serve Client ID, free Sepolia
  testnet USDC, raw-body HMAC-SHA256 webhooks with delivery ids and retries, documented partial /
  overpayment and 7-day expiry semantics, platform-fee and multi-tenant orchestrator support. Gaps:
  no Solana, one testnet, fee wording inconsistent (read the live `metadata.protocolFee`), ToS/country
  page not located.
- **Fallback: direct on-chain USDC watcher on Base Sepolia** (`provider = "onchain-watcher"`,
  exact-amount binding, two RPC sources, all mismatches to the exception queue, no refunds).
- **Fake adapter** stays the deterministic test double, labelled SIMULATION. **BTCPay Server** stays
  P1 for BTC/Lightning (no USDC) and its interactive API-key authorisation is the reference connect UX.
- **Legal gate independent of provider:** Kenya's Virtual Asset Service Providers Act 2025 /
  Regulations 2026 license payment-gateway activity "in or from Kenya"; counsel must classify the
  platform before any mainnet payment (plan §9).
- Human confirmations required before M3 (ADR-0007 checklist): sign in to Request Network with a
  development wallet and confirm Client ID, Sepolia USDC destination, live fee and ToS/Kenya
  eligibility; choose the connect model; state whether a US/SG entity exists (Coinbase path); engage
  Kenyan counsel; confirm the one-merchant-wallet-per-store settlement policy.

M0 gate status: research complete and documented; the plan's sentence "document and choose a supported
alternative before declaring payment integration complete" is satisfied by ADR-0007 pending the owner's
sign-off. No provider account was created and no funds were used.

## 4. Feasibility finding 2: Midnight entitlement proof (plan §7 / M0 gate)

Source: `docs/spikes/midnight-spike.md` and `docs/spikes/midnight-research.md` (version table, ADR-0008).

- **Toolchain validated and pinned:** Compact CLI 0.5.3, toolchain **0.37.0** (language 0.29.0,
  runtime 0.22.0), Midnight.js **6.0.0** (`@midnightntwrk/*`, no hyphen; only
  `@midnight-ntwrk/compact-runtime` keeps the hyphen), proof server **9.0.2**. `compact update 0.37.0`
  is the pinned command; a bare `compact update` is never used.
- **Hello-world runs locally (M0 gate "real local Compact test runs"):** both contracts compile; 24
  simulation tests pass on the real compiled artifacts; one **real proof** was produced for the
  counter's `increment` through `midnightntwrk/proof-server:9.0.2` (`POST /prove` 6.5 s, k = 6,
  "proof ok", container stopped afterwards).
- **Purchase-entitlement design proved in simulation:** issuer authorisation via witness secret +
  `persistentHash` (not `ownPublicKey()`, which is prover-controlled and unsafe for auth), unique
  issuance, issuer-only revocation, holder binding by reopening a salted `persistentCommit`, challenge
  binding with a nullifier set (replay rejected), and a public-state walk showing no secret, salt,
  scope, entitlement id or challenge is ever written on chain.
- **Key finding for plan §7:** Midnight.js 6 exposes proving and submission only; there is **no
  off-chain / merchant-side proof verification API**. `proveEntitlement` therefore has to be an
  on-chain, nullifier-inserting transaction (DUST fee, confirmation latency, public metadata), which is
  the plan's documented fallback. Minimal-design leakage: each proof discloses which commitment it
  reopens (`Set.member`), revocations are public, circuit names are public. The M5 fix is
  `HistoricMerkleTree` membership with a bound path (only the root is disclosed), a separate revocation
  handle set, epoch-scoped nullifiers and a `blockTimeLt` deadline.
- **NOT DONE:** no deployment, submission or indexer read-back (full node + indexer not started:
  roughly 3.5–3.9 GB RAM free with concurrent builds; `compose.midnight.yml --profile network` and
  `env:up/env:down` are ready); no real proof for the entitlement circuits themselves (keys compile,
  44 MB); nothing tested in a browser, with Lace or inside Next.js (the ledger WASM must stay out of
  the Next bundle; client-only island or separate Vite app in M5).
- **Network note:** Preview is the only token-free public test network; Preprod and mainnet require a
  Blockfrost project id, so plan §7's "Preprod" step should read "Preview first". Node 26 ran
  everything, but Midnight.js engines say >= 22.12 and Wallet SDK 2.0.1 is untested on 26; use Node 22
  LTS for the issuer container.

M0 gate status: Compact hello-world and the spike design run locally with real artifacts and one real
proof; the "deployed on local devnet" evidence is the first M5 task.

## 5. Unresolved blockers and open gate items

None of these block starting M1; items 1–3 block M3/M5 work respectively. Item 0 is the one plan §8
gate word ("CI green") that this report cannot claim.

0. **CI has never executed.** The repository has no git remote and `.github/workflows/ci.yml` has never
   run on GitHub Actions. Every CI step was executed locally with the same commands (Node 26, not the
   pinned Node 22; Compact installed locally, not via the workflow's SHA-256-checked installer). "Code
   complete" below therefore means "the CI commands pass locally"; the first push must be watched and
   the gate re-read as green only after that run.
   _Correction 2026-12-12:_ the remote `mwihoti/midnight-shopify` exists; M0 and the Hushh adapter
   were pushed on 2026-12-11 (102 commits) and `.github/workflows/ci.yml` ran green on 2c16dea. The
   "CI green" gate word is therefore met for M0.
1. **Owner decisions pending (plan §14):** ADR-0001–0006 are "Accepted (proposed in plan, pending
   explicit confirmation)"; ADR-0007 (payment provider) is Proposed and lists the confirmations above.
2. **Kenya VASP classification** (legal) before any mainnet payment; outcome to be recorded in a
   follow-up ADR.
3. **Midnight local devnet run** (deploy + submit + indexer read-back) not yet executed; needs roughly
   2 GB free RAM for three containers.
4. **Playwright in CI** stays `continue-on-error` until M6 makes it a gate (it passed locally, 8/8).
5. **Node version:** development ran on Node 26; CI and `.node-version` pin 22. Midnight packages are
   validated on 22/24 only.
6. **Known limits of the skeletons (by design, not bugs):** issuer `/v1` routes are locked without
   `ISSUER_INTERNAL_TOKEN`; `/ready` returns 503 when Postgres or Redis is down; worker processors
   only acknowledge; the node-app `dist/index.js` bundles run under plain `node` and are boot-tested in
   CI, but no Dockerfile / `pnpm deploy` packaging exists yet (M6). Both HTTP services bind to loopback
   by default (`API_BIND_HOST`, `ISSUER_BIND_HOST`); containers must set `0.0.0.0` explicitly.

## 6. State left on the development machine

- Compose project `veilcommerce` running: `veilcommerce-postgres-1` (migrated, seeded) and
  `veilcommerce-redis-1` (flushed; no app data). No app processes, no Midnight containers.
- Root `.env` is a copy of `.env.example` (gitignored; refreshed in verification round 1 so the
  issuer still boots with the token left empty). Compact default toolchain is 0.37.0. The dev
  database has all four migrations applied and is re-seeded.
- Playwright Chromium 1255 is installed in `~/.cache/ms-playwright`.

## 7. Verification round 1 (fixes applied after the integration pass)

Independent verifiers reviewed the M0 tree; every finding was fixed at the root cause (no test was
weakened, no M1 feature was added). Summary, in severity order as reported:

1. **Compact CLI was a hidden prerequisite.** `contracts/purchase-entitlement` `typecheck`/`test`/
   `build` exited 2 without `compact` on PATH, so the README's "what CI runs" line was red on a
   clean machine. `scripts/compile.mjs` now has `--optional`: without the CLI it prints a loud
   SKIPPED banner and exits 0 (the follow-up `tsc`/`vitest` command is skipped too, since nothing can
   be compiled); with `CI=true` or `VEIL_REQUIRE_COMPACT=1` it still fails. README, RUNBOOK and
   CONTRIBUTING describe the real behaviour.
2. **Integration tests ignored `.env`.** `apps/worker` and `apps/api` integration suites now load the
   repo-root `.env` exactly like their processes do (shell first, then `.env`, then defaults), so the
   documented port knobs are honoured and `queue.obliterate` can no longer hit a foreign Redis. All
   three real-service suites (`packages/db`, `apps/api`, `apps/worker`) **fail instead of skipping
   when `CI=true`**.
3. **ADR-0008 described overrides that did not exist.** `pnpm-workspace.yaml` now pins
   `@midnightntwrk/ledger-v9 1.0.2` and `@midnightntwrk/onchain-runtime-v4 4.0.2` via `overrides`
   (lockfile gained only the `overrides` block; resolution unchanged). ADR-0008 and both spike docs
   state exactly what is pinned and why `zkir-v3`/`wallet-sdk` wait for M5.
4. **Mainnet guard was conditional in `packages/config`.** `productionMoneyViolations()` and
   `loadPublicEnv()` now refuse any id containing `mainnet` regardless of `APP_ENV` /
   `ALLOW_PRODUCTION_PAYMENTS` (plan §7). Tests assert the refusal in an armed production
   configuration; the issuer keeps its own second refusal.
5. **RLS left the public storefront and store onboarding to the BYPASSRLS role; identity tables had
   no RLS.** New migration `0002_rls_identity_public_read.sql`: RLS on `users`, `organizations`,
   `memberships` keyed on `app.current_user_id` (own row, same-org members read-only, owner writes),
   `stores_published_public_read` (SELECT of published stores for slug resolution) and
   `stores_org_member_access` (members create/read/update their organisation's stores). New helpers
   `withUserScope` / `withPublicScope`, repository methods `findPublishedBySlug` / `listForUser`, and
   integration tests for every boundary (cross-user email read/update, cross-org store and
   membership inserts, public-path writes). All 16 tables now have RLS.
6. **`trustProxy: true` was hardcoded in the API.** New `TRUST_PROXY` env (`false` default | `true` |
   IP/CIDR list) drives Fastify; tests prove `X-Forwarded-For` is ignored by default and honoured
   only when opted in. THREAT_MODEL T16 updated.
7. **`.env.example` shipped a working `ISSUER_INTERNAL_TOKEN`.** The key is now empty (issuer
   locked) and `loadIssuerEnv` rejects template-looking values (`PLACEHOLDER`, `CHANGE_ME`,
   `example`, ...), with tests.
8. **CI piped `releases/latest` into `sh`.** The contracts job downloads the installer from the pinned
   tag `compact-v0.5.3`, checks its SHA-256 (`COMPACT_INSTALLER_SHA256`) and only then runs it; the
   cache key includes the release tag. Docs show the same recipe.

Re-verified after the round-1 fixes with the same command list as §2 (then 252 tests and 3
migrations); §2 now shows the figures after round 2, which supersede them.

## 8. Verification round 2 (fixes applied after round 1)

Findings on the round-1 tree, in severity order as reported, and what changed:

1. **`pnpm build` emitted `dist/` that could not run.** `tsc` output imported the libraries'
   `./src/index.ts` exports, so `node apps/api/dist/index.js` failed with `ERR_MODULE_NOT_FOUND` and
   `start` quietly used `tsx` instead. Root cause fixed rather than documented away: each node app's
   `build` now runs `scripts/bundle-node-app.mjs` (esbuild, ESM, `node22` target), which inlines the
   `@veilcommerce/*` libraries and leaves third-party packages external; a third-party package reached
   only through a workspace library but absent from the app's `dependencies` fails the build with the
   manifest line to add (`apps/api` therefore declares `drizzle-orm` and `postgres`). `start` is
   `node dist/index.js`; `dev` stays `tsx watch`. The dead `tsconfig.build.json` files were removed. CI
   boots the three bundles after building them (`/health`, `/ready`, worker SIGTERM → exit 0). The
   same smoke ran locally (§2).
2. **§2 table was stale** (245 tests / 2 migrations after round 1 had changed both). The table is
   refreshed from a fresh run; rows that were not executed again are marked **NOT RE-RUN** instead of
   being left implicit. The issuer row now states which token setup produced 401 vs 503.
3. **API bound `0.0.0.0` with no knob.** New `API_BIND_HOST` (shared schema, default `127.0.0.1`,
   warning logged for a non-loopback value), mirrored from `ISSUER_BIND_HOST`; `.env.example`, root
   README, RUNBOOK and `apps/api/README.md` describe it. A fresh clone no longer listens on the LAN or
   the Docker bridges.
4. **"CI green" was unverifiable and not disclosed.** Added as open gate item 0 in §5 and in the
   `.github/` row of §1.
5. **Actions pinned to mutable major tags.** `actions/checkout`, `pnpm/action-setup`,
   `actions/setup-node`, `actions/cache` and `actions/upload-artifact` are pinned to full commit SHAs
   (resolved from the upstream tags on 2026-12-10, version in a trailing comment); Dependabot's
   `github-actions` ecosystem was already configured and keeps the SHAs current.
6. **No test for the production error envelope.** `apps/api/src/server.test.ts` now builds the server
   with `NODE_ENV=production`, throws a non-`AppError` with database-looking text from a route and
   asserts the body is exactly `{ error: { code: 'INTERNAL', message, requestId } }` with no stack or
   internals; a sibling test asserts `details.cause` is present outside production.
7. **`stores_org_member_access` was `FOR ALL` for every member.** New migration
   `0003_rls_store_writes_by_role.sql` drops it in favour of `stores_org_member_read` (SELECT for any
   member) and `stores_org_manager_insert/update/delete` (membership role `owner`/`admin`, or
   `organizations.owner_id`, via the SECURITY DEFINER helper
   `veilcommerce_current_user_managed_org_ids()`). Integration test added: a plain member lists the
   organisation's stores but gets zero rows on UPDATE/DELETE and `42501` on INSERT; an admin and the
   owner can do all three; an outsider cannot; the exact policy set on `stores` is asserted. `README`,
   repository comments and this report updated; migration 0002 was not edited (already applied).

Not changed, with reasons: nothing was out of scope; no finding was contested.

## 9. Addenda

- **2026-12-11 — Hushh phase (user-directed addition, ADR-0009).** A `hushh` payment adapter (NIGHT on
  Midnight testnet, vendored MIT Hushh SDK, own Compact 0.36.1 toolchain tuple in
  `packages/payments-hushh`), a fifth migration (`0004_hushh_provider`), the web "Pay with Hushh" island
  and a localnet end-to-end with real proofs were added after this report. Verification, evidence,
  capability statement and owner decisions: [HUSHH_REPORT.md](./HUSHH_REPORT.md). §6 above describes
  the machine state at M0 (four migrations then; five now).
