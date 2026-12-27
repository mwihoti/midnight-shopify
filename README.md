# VeilCommerce (provisional name) — pre-alpha, M5 near-complete (devnet-verified privacy credentials), M6 hardening started

VeilCommerce is a Shopify-inspired, independent multi-tenant commerce SaaS for **digital
products**: merchants create branded storefronts, receive crypto payments **directly into their own
merchant payment accounts** (no custody, no pooling), and can optionally issue
**privacy-preserving purchase entitlements** on the Midnight test network. Buyers never need a
wallet to buy.

**Status: M0 through M4 code complete; M5 (Midnight privacy) near-complete — the full credential
lifecycle (claim, on-chain issue, prove, verify, revoke) runs against a real local Midnight devnet
(node + indexer + proof server) with a buyer-facing credential panel; still open: a public
test-network (Preview) deployment and a wallet-bound commitment. M6 pilot hardening has started
(per-route rate limits, issuer-failure alerting, server-issued claim challenges, payment-accounts
UI, env-drift CI check).** Merchants can register
with email + password, sign in, create stores, edit their settings and publish them; a published
store is served at `/s/<slug>` and a draft or archived one answers 404. Two accounts cannot see
each other's stores, products or orders (RLS plus per-request scoping; the M1 gate, extended
through every later milestone). M2 adds products with exact integer prices, private file uploads
reached through a storage port with server-side **byte verification and quarantine** (no malware
scanning — [ADR-0012](docs/ADRs/0012-object-storage-port-and-asset-quarantine.md)), a
published-only public catalogue with product pages, and a cookie-backed cart whose totals are
always computed by the server. M3 adds a buyer checkout with server-side USDC/NIGHT pricing, a
`PaymentAdapter` interface (a labelled `fake` adapter is the only one live-exercised in this
environment; `request-network`/`onchain-watcher`/`hushh` are implemented and unit-tested but
OWNER-BLOCKED from live exercise — no sandbox credentials, no funded wallet, no reachable
RPC/indexer), signed webhook ingress and a worker-side payment-reconciliation sweep. M4 adds
entitlement minting on a settled order, a real Postgres-backed outbox and delivery worker, magic-link
download tokens that are always freshly minted and never reused, a streamed (not signed-URL)
download route gated on an entitlement + token check, transactional email, and merchant
exception-resolution/refund routes. M5 adds a real Midnight `purchase-entitlement` contract
(`HistoricMerkleTree` membership, `issue`/`revoke`/`proveEntitlement`/`rotateIssuer` circuits,
verified against the pinned Compact compiler 0.37.0) and wires it end to end:
`apps/privacy-issuer` signs with `MidnightSimulationSigner` (the real compiled contract
in-process) or, when a contract address and wallet seed are configured, with the real
`MidnightProviders`-backed chain signer against a local devnet (node + indexer + proof server);
`apps/worker` runs issue/revoke processors with reconcile-by-commitment-before-resubmit; the
`apps/api` claim/challenge routes nest under the order path (the order id is the capability), the
claim signature covering a server-issued one-time challenge (T11); and the buyer claims and proves
from a credential panel on the order page (`packages/midnight-credentials`, an isolated Vite
island, same pattern as `packages/payments-hushh`). The full lifecycle — claim, on-chain issue,
prove, indexer-verified challenge, replay rejection, revoke, post-revoke rejection — passes against
the devnet (`apps/worker/src/jobs/credential-lifecycle.devnet.integration.test.ts`).
The HTTP API runs as a Vercel function inside `apps/web`
([ADR-0010](docs/ADRs/0010-api-as-vercel-functions-in-web.md)) against a Neon Postgres with a
restricted login role; accounts and sessions are our own
([ADR-0011](docs/ADRs/0011-built-in-accounts-and-sessions.md)). **What is NOT there:** a deployment
to a PUBLIC Midnight test network (Preview needs a funded seed and a human for the faucet captcha —
the devnet above is local), a wallet-bound commitment (the holder secret lives in the browser's
localStorage; a Lace-driven proof has never been exercised), any secret-backend integration
beyond the `local-dev://` scheme (`vault://`/KMS/Secret Manager refs stay `not_configured`),
malware scanning, email verification, password reset and an admin role (M6). Unimplemented API
routes answer with the standard `404 NOT_FOUND` envelope (`apps/api/routes.md` is the contract)
and every placeholder page names the milestone that delivers it. Nothing here handles real money or
Midnight mainnet, and every simulation is labelled as such. Read
[docs/BUILD_MVP_PLAN.md](docs/BUILD_MVP_PLAN.md) for the full plan, and each milestone's own report
(`docs/M1_REPORT.md` through `docs/M5_REPORT.md`) for what it delivered and verified.

**User-directed addition (2026-12-11): "Pay with Hushh" — NIGHT on Midnight testnet**
([ADR-0009](docs/ADRs/0009-hushh-payment-adapter.md)). `packages/payments-hushh` implements the
`hushh` payment adapter on the [Hushh Protocol](docs/spikes/hushh-research.md) (a third-party,
unaudited prototype on Midnight **preprod**): the server chooses the note secret `rho`, the buyer
deposits unshielded test NIGHT under the resulting commitment from their own wallet, the merchant
claims with their own Hushh passport key; the platform never holds NIGHT or keys. Status: **adapter +
localnet proof done** (real proofs through node, indexer and proof server:
[docs/spikes/hushh-spike.md](docs/spikes/hushh-spike.md)); **checkout wiring and the worker-side
reconciliation sweep shipped in M3**, but — like the other two non-`fake` adapters — are
OWNER-BLOCKED from live exercise (no funded wallet, no reachable preprod node/indexer); the merchant
payment-accounts settings UI shipped in M6 (`/dashboard/<store>/payments`); browser wallet flow and
preprod not yet verified.
TESTNET · NIGHT has no monetary value; tips are public (sender, amount, receiving wallet), only the
recipient's identity is not in the tip. Integration report: [docs/HUSHH_REPORT.md](docs/HUSHH_REPORT.md).

## Milestone status

| Milestone                  | Scope (plan §8)                                                                                                           | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0 Foundation and spikes   | Repo bootstrap, env schema, Compose DB/Redis, CI, migrations, seed, design system, Compact hello-world, provider research | **Code complete**, gate items awaiting the owner: [docs/M0_REPORT.md](docs/M0_REPORT.md). Research: [Midnight](docs/spikes/midnight-research.md), [payments](docs/spikes/payment-provider-spike.md)                                                                                                                                                                                                                                                                   |
| M1 Multi-tenancy           | Auth, organisations, stores, publishing                                                                                   | **Code complete (2026-12-14)**, with the open items of [docs/M1_REPORT.md](docs/M1_REPORT.md) §8 carried into M2 (live post-deploy checks, Neon password rotation, ADR-0011 still Proposed); contract in [docs/M1_DESIGN.md](docs/M1_DESIGN.md). The API runs as a Vercel function inside `apps/web` ([ADR-0010](docs/ADRs/0010-api-as-vercel-functions-in-web.md)) with built-in accounts ([ADR-0011](docs/ADRs/0011-built-in-accounts-and-sessions.md))             |
| M2 Product and storefront  | Product CRUD, private uploads, storefront, cart                                                                           | **Code complete (2026-12-15)**: contract in [docs/M2_DESIGN.md](docs/M2_DESIGN.md), storage port and asset quarantine in [ADR-0012](docs/ADRs/0012-object-storage-port-and-asset-quarantine.md); gate asserted in `apps/api`'s integration suites and in `apps/web/e2e/m2-catalogue.spec.ts`; report: [docs/M2_REPORT.md](docs/M2_REPORT.md)                                                                                                                          |
| M3 Checkout                | Adapter interface, fake adapter, USDC sandbox, webhooks, reconciliation                                                   | **Code complete (2026-12-16)**: `PaymentAdapter` interface + `fake`/`request-network`/`onchain-watcher`/`hushh` implementations (only `fake` is live-exercised; the other three are OWNER-BLOCKED, see above), server-side pricing, signed webhook ingress, worker reconciliation sweep; contract in [docs/M3_DESIGN.md](docs/M3_DESIGN.md), report: [docs/M3_REPORT.md](docs/M3_REPORT.md)                                                                           |
| M4 Delivery and operations | Entitlements, outbox worker, magic links, signed downloads, email                                                         | **Code complete (2026-12-17)**: entitlement minting, Postgres-backed outbox + delivery worker, never-reused download tokens, a streamed signed-download route, `@veilcommerce/email`, merchant exception/refund routes; contract in [docs/M4_DESIGN.md](docs/M4_DESIGN.md), report: [docs/M4_REPORT.md](docs/M4_REPORT.md)                                                                                                                                            |
| M5 Midnight privacy        | Issuer, commitments, wallet connect, claim/prove/revoke, test-network deployment                                          | **Near-complete (2026-12-23)**: contract + issuer/worker/API issuance, revocation, claim (holder-signed over a server challenge) and the buyer credential panel done; the full lifecycle verified against a real local devnet (node/indexer/proof server). Open: a public Preview-network deployment (funded seed + faucet captcha) and a wallet-bound commitment; contract in [docs/M5_DESIGN.md](docs/M5_DESIGN.md), report: [docs/M5_REPORT.md](docs/M5_REPORT.md) |
| M6 Pilot hardening         | Security review, backups, observability, e2e, runbook                                                                     | **Started (2026-12-23)**: per-route rate limits on downloads and credential writes (T12/T19), issuer-failure alerting (T7), server-issued claim challenges (T11), the merchant payment-accounts UI, an `.env.example` drift check in CI. Open: backups/restore drill, observability, security review, demo store                                                                                                                                                      |

## Prerequisites

- Node.js 22 LTS (`engines: >=22`; `.node-version` pins 22). Node 24 also works; Node 23 is known
  not to install Midnight dependencies.
- pnpm 12.4.2 (`corepack enable` picks it up from `packageManager`, or `npm i -g pnpm@12.4.2`).
- Docker with Compose v2 (PostgreSQL 17 + Redis 7 for local development).
- Compact CLI (optional): without it the contracts package and `packages/payments-hushh` print a
  loud SKIPPED banner and the root `pnpm typecheck` / `pnpm test` / `pnpm build` still pass;
  `pnpm contracts:*` and the CI `contracts` job require it (pinned install below; set
  `VEIL_REQUIRE_COMPACT=1` to make the root scripts fail instead of skipping). Hushh needs a second
  toolchain, 0.36.1, installed side by side with `compact update --no-set-default 0.36.1` (the
  package's compile script does this itself; the default stays 0.37.0).
- About 4 GB of free RAM is enough for the dev servers; the Midnight local devnet needs more.

## Quickstart (fresh clone)

```sh
pnpm install
cp .env.example .env
docker compose -f infra/docker-compose.yml up -d --wait   # --wait blocks until Postgres/Redis pass their healthchecks
pnpm db:migrate
pnpm db:seed
pnpm dev            # web http://localhost:3000, api :4000, privacy-issuer :4100, worker
pnpm lint && pnpm typecheck && pnpm test   # CI runs these plus format:check, migrate, seed and build
```

`pnpm test` includes real-Postgres/Redis suites (`packages/db`, `apps/api`, `apps/worker`). They read
`DATABASE_URL` / `REDIS_URL` from your shell, then the repo-root `.env`, so the compose port knobs are
honoured; without the compose services they **skip loudly** on a developer machine and **fail when
`CI=true`**. The contracts package skips (loudly) when the Compact CLI is missing; CI runs it in a
dedicated job with the CLI installed.

Smoke checks once `pnpm dev` is up:

```sh
curl -s localhost:4000/health   # {"status":"ok","service":"api",...}
curl -s localhost:4000/ready    # per-dependency PostgreSQL / Redis probes (503 if either is down)
curl -s localhost:4100/health   # privacy-issuer (its /v1 routes are locked until ISSUER_INTERNAL_TOKEN is set)
```

Both HTTP services bind to loopback by default (`API_BIND_HOST` / `ISSUER_BIND_HOST` = `127.0.0.1`), so
nothing is reachable from the LAN or Docker bridge networks unless you set those explicitly.

Built artefacts (what containers will run; `pnpm dev` does not need them):

```sh
pnpm build                                  # libs: tsc; node apps: esbuild bundle -> apps/<app>/dist/index.js; web: next build
pnpm --filter @veilcommerce/api start       # node dist/index.js (same for worker and privacy-issuer)
```

End-to-end smoke (Playwright, Chromium only):

```sh
pnpm --filter @veilcommerce/web exec playwright install chromium   # one-time browser download
pnpm test:e2e        # locally reuses the server on :3000 (pnpm dev or a built `next start`); CI builds+starts itself
```

Compact contracts (optional at M0; needs the CLI, installed from a **pinned release** with a
checksum check, never `releases/latest` — ADR-0008):

```sh
curl --proto '=https' --tlsv1.2 -LsSf -o /tmp/compact-installer.sh \
  https://github.com/midnightntwrk/compact/releases/download/compact-v0.5.3/compact-installer.sh
echo "5ad9c8f53dd09c39ebd4290dc47d1742d36b01ad65859eed41e7658ac65bdff8  /tmp/compact-installer.sh" | sha256sum --check
sh /tmp/compact-installer.sh
compact update 0.37.0      # pinned toolchain, see ADR-0008
pnpm contracts:compile
pnpm contracts:test
```

Hushh adapter (own toolchain tuple, see [docs/RUNBOOK.md](docs/RUNBOOK.md) §11):

```sh
compact update --no-set-default 0.36.1                     # second toolchain; default stays 0.37.0
pnpm --filter @veilcommerce/payments-hushh test            # compile +0.36.1 --skip-zk, then 16 files / 214 tests (in-process simulation)
pnpm --filter @veilcommerce/payments-hushh e2e:env:up      # optional: localnet (node + indexer + proof server, ~2 GB RAM)
pnpm --filter @veilcommerce/payments-hushh e2e:local       #   real-proof end-to-end (~3 min), then e2e:env:down
```

Notes:

- `.env.example` contains placeholders only (and leaves `ISSUER_INTERNAL_TOKEN` empty: the issuer
  refuses template-looking tokens, so copying the file can never unlock it). Defaults point at the
  local devnet (`MIDNIGHT_NETWORK_ID=undeployed`) and the labelled **SIMULATION** payment adapter
  (`PAYMENT_PROVIDER=fake`). Any id containing `mainnet` is refused at startup by every process,
  unconditionally: no `APP_ENV` / `ALLOW_PRODUCTION_PAYMENTS` combination enables it in the MVP.
  `TRUST_PROXY=false` by default, so `X-Forwarded-For` is ignored unless you name your proxy.
- pnpm 12 requires build scripts to be approved; the approved set is in `pnpm-workspace.yaml`.
  `verifyDepsBeforeRun` is set to `warn` so `pnpm run` never rewrites the lockfile behind your
  back; run `pnpm install` explicitly after changing a `package.json`.
- `pnpm db:migrate` applies the thirteen committed migrations (0000-0012: schema; RLS roles + store
  policies; identity policies + public published-store read; role-based store writes; `hushh`
  provider enum value, `settlement_config` / `provider_data` jsonb columns and the no-mainnet CHECK;
  M1 accounts + sessions tables and the two SECURITY DEFINER identity lookups; M2 asset state
  machine and the restrictive public-catalogue policies; M3 `request-network` provider and the
  one-active-account-per-provider index; M5 credential challenges + holder key and their RLS; M6
  claim challenges and their RLS) and is the
  only supported way to create the `veilcommerce_app` / `veilcommerce_service` roles; do not use
  `drizzle-kit push`. `pnpm db:seed` is idempotent, labelled DEMO/SEED DATA and refuses
  `APP_ENV=production`.
- The dev/CI `DATABASE_URL` is the compose superuser, which bypasses RLS. Any shared deployment must
  connect as a restricted login (`pnpm db:provision-roles`); the API checks this at startup outside
  `APP_ENV=local` and refuses to start otherwise (RUNBOOK §4, §10.2).
- Node apps and `packages/db` read the repo-root `.env` (dotenv); `next.config.ts` loads the same
  file. Without it, `pnpm db:migrate` fails fast with a readable "missing DATABASE_URL" message.

## All root scripts

| Script                                        | What it runs                                                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`                                    | `turbo run dev` (all apps, persistent)                                                                                               |
| `pnpm build`                                  | `turbo run build` (`tsc` for libs, esbuild bundle to `dist/index.js` for node apps, `next build` for web, compile for contracts)     |
| `pnpm lint`, `pnpm typecheck`, `pnpm test`    | `turbo run <task>` across every workspace package                                                                                    |
| `pnpm test:e2e`                               | Playwright smoke test in `apps/web` (needs Chromium installed, see quickstart)                                                       |
| `pnpm db:migrate` / `db:seed` / `db:generate` | `packages/db`: apply migrations / dev seed / drizzle-kit generate                                                                    |
| `pnpm db:provision-roles`                     | `packages/db`: idempotently create the `veilcommerce_api` / `veilcommerce_worker` login roles on a deployed database (RUNBOOK §10.2) |
| `pnpm contracts:compile` / `contracts:test`   | `contracts/purchase-entitlement`: Compact compile / simulation tests                                                                 |
| `pnpm format` / `format:check`                | Prettier write / check                                                                                                               |

## Repository layout

```text
apps/
  web/                 Next.js 16 App Router + Tailwind v4 (Turbopack). Landing, /pricing hypothesis, /register, /login,
                       /dashboard (store list, new store, store settings with publish/unpublish/archive, products with the
                       file panel, payment accounts), public storefront /s/[slug] with product pages, a cookie cart and the
                       buyer credential panel on the order page (island assets synced into public/credentials/); hosts the
                       API on Vercel through app/api/[[...path]]/route.ts and calls it in-process from server
                       components/actions (lib/api/); security headers (CSP report-only), dark mode; Playwright smoke,
                       two-tenant M1 e2e and the M2-M6 gate/tenancy/credentials/payment-accounts specs in e2e/. /admin stays
                       a placeholder (M6; no milestone built it into the plan's own table, and M4 shipped without it).
  api/                 Fastify 5. /health, /ready (PostgreSQL probe; Redis optional), /v1/meta, /v1/auth/* (register, login,
                       logout, me; scrypt + opaque HttpOnly session cookie, CSRF guard, 10/min auth rate limit), /v1/stores*
                       (list/create/get/patch under RLS), /v1/public/stores/:slug, checkout/orders (M3), signed downloads and
                       merchant exception/refund routes (M4), webhook raw-body scope; every other plan §5 route answers the
                       standard 404 envelope until its milestone (contract: routes.md). Runs standalone on :4000 locally and
                       as a Vercel function inside apps/web (ADR-0010).
  worker/              BullMQ 6: outbox poller over ports, three named queues, deterministic dedupe job ids, capped backoff;
                       a real Postgres-backed outbox store (M4), delivery processors (order email + magic link, M4), the M3
                       payment-reconciliation sweep and the M5 credential-issuance processors (issue/revoke with
                       reconcile-by-commitment, repeated-signing-failure alerting (T7), devnet lifecycle integration test).
  privacy-issuer/      Fastify 5 isolated Midnight issuer: /health, token-guarded /v1/issue, /v1/revoke,
                       /v1/commitments/:commitment and /v1/issuer/info; MidnightSimulationSigner (real compiled contract
                       in-process) or the chain signer (real MidnightProviders against a devnet) selected by configuration;
                       loopback bind, unconditional mainnet refusal, local-dev:// secret scheme only.
packages/
  config/              tsconfig base + zod env schemas (loadServerEnv for worker/issuer, loadApiEnv for the HTTP API,
                       loadPublicEnv for the browser; production-money guard). Implemented, tested.
  shared/              Error codes/AppError, Result helpers, zod primitives (slug, money, idempotency), state transition tables. Implemented, tested.
  commerce/            computeCartTotal with exact bigint arithmetic and tenant/publish checks. Implemented, tested.
  payments/            PaymentAdapter interface and normalised invoice/event types (provider ids incl. `hushh`). `fake`,
                       `request-network`, `onchain-watcher` and `hushh` adapters implemented (M3); only `fake` is
                       live-exercised in this environment.
  payments-hushh/      "Pay with Hushh" adapter (NIGHT on Midnight testnet, ADR-0009): vendored MIT Hushh SDK (vendor/, NOTICE.md),
                       Hushh contracts recompiled with Compact 0.36.1 into gitignored src/managed/, server adapter (/server),
                       browser-safe deposit helpers (/client), simulation chain (/testing), localnet e2e with evidence log (e2e/).
                       Own Ledger-9.1 dependency tuple; never mix with packages/midnight's runtime.
  storage/             Object-storage port (ADR-0012): one StoragePort interface, memory/fs/s3 drivers, hand-written SigV4
                       (no AWS SDK), tenant-prefixed key builder, filename sanitiser, signature sniffer and the sink-token
                       HMAC. No other package may import an S3 client or build an object URL; there is no public-URL getter.
  email/               `@veilcommerce/email` (M4): a labelled `fake` provider (captures sent messages for tests) and a real
                       HTTP provider adapter, used by the worker's delivery processors for order receipts and download
                       magic links.
  db/                  Drizzle schema (20 tables, composite tenant FKs, including entitlements/download_tokens/outbox_jobs
                       from day one), 13 migrations (schema + RLS on every table, several SECURITY DEFINER lookups, the M2
                       asset state machine and restrictive public-catalogue policies, the M3 `hushh`/`request-network`
                       provider and payment-account columns, the M5/M6 credential challenge + claim-challenge tables with
                       their RLS), idempotent seed, withStoreScope/withUserScope/
                       withPublicScope/withPublicStoreScope/withServiceScope, repositories (accounts, sessions,
                       organizations, stores, products, product assets, public catalogue, audit events, orders, payment
                       attempts, entitlements, download tokens, outbox jobs), assertRestrictedLogin
                       (refuses superuser/BYPASSRLS/table-owner logins outside APP_ENV=local), provision-roles script;
                       integration tests against a throw-away database.
  ui/                  Design system: oklch tokens (styles/theme.css), Button/Input/Label/Textarea/Card/Badge/Alert/Table/
                       Skeleton/Separator/StatusPill incl. mandatory "simulation"/"testnet" badges; RTL tests.
  midnight/            Pinned Midnight.js 6 / compact-runtime tuple, network-id + endpoint helpers (refuse mainnet);
                       credential primitives (commitments, claim messages, ed25519 holder binding), the devnet chain layer
                       (seed wallet, providers, issuer + holder contract clients, chain-read) and the deploy script.
  midnight-credentials/ Buyer credential panel (M5): claim/prove/verify island on Midnight.js 6, built with Vite (WASM as
                       assets) and synced into apps/web/public/credentials/; DOM tests. Same isolation pattern as
                       payments-hushh.
contracts/
  purchase-entitlement/  Compact sources (hello-world counter + purchase-entitlement), compile script pinned to toolchain 0.37.0,
                         runtime-simulation tests, opt-in real proof-server test. Compiler output is gitignored.
infra/
  docker-compose.yml   PostgreSQL 17 + Redis 7 for local development (127.0.0.1 only, dev credentials).
docs/
  BUILD_MVP_PLAN.md, M0_REPORT.md, M1_DESIGN.md, M1_REPORT.md, M2_DESIGN.md, M2_REPORT.md, M3_DESIGN.md, M3_REPORT.md,
  M4_DESIGN.md, M4_REPORT.md, M5_DESIGN.md, M5_REPORT.md, HUSHH_REPORT.md, THREAT_MODEL.md, RUNBOOK.md, ADRs/, spikes/,
  deployments/   (see docs/README.md)
.github/
  workflows/ci.yml, dependabot.yml
```

Package naming is `@veilcommerce/<name>`. Libraries are consumed as TypeScript source
(`exports -> ./src/index.ts`; Next.js `transpilePackages`, node apps via `tsx` in `dev`), so no build
step is needed for `pnpm dev` or `pnpm test`. For a deployable, each node app's `build` bundles the
workspace libraries into `dist/index.js` with esbuild (`scripts/bundle-node-app.mjs`; third-party
packages stay external and must be declared in the app's `dependencies`), and `start` runs it with
plain `node`.

## Key conventions

Interface and copy follow [docs/UI_GUIDE.md](docs/UI_GUIDE.md): one `h1` per page, `PageHeader`
for dashboard pages, `EmptyState` for empty lists, plain seller-facing words (no milestone tags
or em dashes), and `testnet`/`simulation` badges whenever a fake or non-production path is on
screen. Design tokens and primitives live in `packages/ui`; the frame (header, footer, breadcrumbs)
lives in `apps/web/components`.

- TypeScript strict, ESM only, `verbatimModuleSyntax`; relative imports in node packages use
  explicit `.js` extensions (`moduleResolution: NodeNext`). Exact dependency pins, committed lockfile.
- `apps/web` and `packages/ui` type-check with `moduleResolution: Bundler`. Turbopack resolves the
  libraries' `.js -> .ts` imports only under NodeNext, so `next.config.ts` points it at
  `apps/web/tsconfig.turbopack.json` and Next's inline type check is off; `pnpm typecheck` is the
  type gate (it runs before any build in CI).
- Single root `eslint.config.js` (flat) and Prettier; `pnpm lint typecheck test` must pass before
  a PR (see [CONTRIBUTING.md](CONTRIBUTING.md)).
- Money is integer minor units (bigint); crypto amounts are integer base units or exact decimals.
- Payment provider is the settlement authority; Midnight is an entitlement/privacy layer, not
  private settlement ([ADR-0005](docs/ADRs/0005-optional-midnight-wallet-issuer-attested-proofs.md)).
- Midnight versions are pinned as one validated tuple
  ([ADR-0008](docs/ADRs/0008-midnight-toolchain-pinning-policy.md), values in
  [docs/spikes/midnight-research.md](docs/spikes/midnight-research.md)). The one exception is
  `packages/payments-hushh`, which must match the Hushh preprod contracts (Compact 0.36.1 /
  compact-runtime 0.21.0 / Midnight.js 5.0.2) and therefore carries its own pins
  ([ADR-0009](docs/ADRs/0009-hushh-payment-adapter.md)); compiled modules from the two runtimes
  never meet in one bundle.
- `vendor/**` directories are upstream third-party code (currently only
  `packages/payments-hushh/vendor/hushh-sdk`): change them only by re-syncing from the pinned upstream
  commit and recording every local modification in the directory's `NOTICE.md`.

## Documentation

- [docs/README.md](docs/README.md) — index of all documents and ADRs
- [docs/BUILD_MVP_PLAN.md](docs/BUILD_MVP_PLAN.md) — the plan this repo implements
- [docs/M0_REPORT.md](docs/M0_REPORT.md) — M0 deliverables, verification results, feasibility findings, open gate items
- [docs/M1_DESIGN.md](docs/M1_DESIGN.md) — M1 implementation contract (topology, API env, migration 0005, auth and store
  routes, web pages) with the deviations recorded during implementation
- [docs/M1_REPORT.md](docs/M1_REPORT.md) — what M1 delivered, how it was verified and what stayed open
- [docs/M2_DESIGN.md](docs/M2_DESIGN.md) — M2 implementation contract (storage port, asset lifecycle, migration 0006 and
  the public-catalogue scope, product/asset/public API, storefront and cart) with its recorded deviations
- [docs/M2_REPORT.md](docs/M2_REPORT.md) — what M2 delivered and verified, and the gate evidence
- [docs/M3_DESIGN.md](docs/M3_DESIGN.md) — M3 implementation contract (adapter interface, invoice lifecycle, signed
  webhooks, worker reconciliation) with its recorded deviations
- [docs/M3_REPORT.md](docs/M3_REPORT.md) — what M3 delivered and verified, and the gate evidence
- [docs/M4_DESIGN.md](docs/M4_DESIGN.md) — M4 implementation contract (entitlements, outbox worker, download tokens,
  signed downloads, email, exception/refund) with its recorded deviations
- [docs/M4_REPORT.md](docs/M4_REPORT.md) — what M4 delivered and verified, and the gate evidence
- [docs/M5_DESIGN.md](docs/M5_DESIGN.md) — M5 implementation contract (purchase-entitlement contract, issuer service,
  claim/prove/revoke, migrations 0009–0010) with its recorded deviations
- [docs/M5_REPORT.md](docs/M5_REPORT.md) — what M5 delivered and verified (incl. the devnet lifecycle run), and what
  stayed open
- [docs/ADRs/0012-object-storage-port-and-asset-quarantine.md](docs/ADRs/0012-object-storage-port-and-asset-quarantine.md) —
  object storage through a port with `memory`/`fs`/`s3` drivers, and byte verification with quarantine instead of
  malware scanning (implements ADR-0006 rather than superseding it)
- [docs/ADRs/0010-api-as-vercel-functions-in-web.md](docs/ADRs/0010-api-as-vercel-functions-in-web.md) — the HTTP API runs
  as a Vercel function inside `apps/web` (supersedes ADR-0006 in part)
- [docs/ADRs/0011-built-in-accounts-and-sessions.md](docs/ADRs/0011-built-in-accounts-and-sessions.md) — built-in
  email + password accounts and server-side sessions instead of Supabase Auth
- [docs/HUSHH_REPORT.md](docs/HUSHH_REPORT.md) — Hushh integration report (written by the integration stage of the Hushh phase)
- [docs/ADRs/0009-hushh-payment-adapter.md](docs/ADRs/0009-hushh-payment-adapter.md) — the Hushh decision;
  research in [docs/spikes/hushh-research.md](docs/spikes/hushh-research.md), localnet evidence in
  [docs/spikes/hushh-spike.md](docs/spikes/hushh-spike.md)
- [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) — threats, mitigations and the milestone that owns each
- [docs/RUNBOOK.md](docs/RUNBOOK.md) — setup, operations, rotation, incident placeholders
- [docs/ADRs/](docs/ADRs/) — decisions; several are "pending explicit confirmation" by the owner
- [CONTRIBUTING.md](CONTRIBUTING.md) — branch/commit conventions, ADR process, security disclosure

## Licence

MIT, see [LICENSE](LICENSE).
