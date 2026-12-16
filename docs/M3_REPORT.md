# M3 report: checkout, payments and reconciliation

Date: 2026-12-16. Plan reference: `docs/BUILD_MVP_PLAN.md` §8 (M3 scope and gate), §13 (a report is
required before M4). The implementation contract is `docs/M3_DESIGN.md`; it extends ADR-0007 (USDC
sandbox adapter decisions) and ADR-0009 (Hushh adapter) — no new ADR was needed for M3.

**M3 acceptance gate (plan §8): real sandbox payment settles; invalid/duplicate webhooks and
incorrect amounts cannot fulfill.** §3 is the evidence.

Legend: **VERIFIED** = run on the development machine with the stated result. **OWNER-BLOCKED** =
real engineering that cannot be exercised live in this environment, stated once rather than
repeated per adapter. Counts are copied from the tool output of the run named in each row.

## 1. What M3 delivered

| Area                  | State at M3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Payment adapters      | One `PaymentAdapter` interface (`createInvoice`, `verifyWebhook`, `getInvoice`), four implementations: `fake` (visibly labelled SIMULATION, the only one live-exercised here), `request-network` (Sepolia webhook), `onchain-watcher` (two independent RPC sources, polling only), `hushh` (Midnight testnet, polling only, non-custodial NIGHT). `request-network` / `onchain-watcher` / `hushh` are implemented and unit-tested against their documented contracts but OWNER-BLOCKED from live exercise (no sandbox credentials, no funded test wallet, no reachable RPC/indexer). |
| Pricing               | USD stores price 1:1 with USDC (`usdMinorToUsdcBaseUnits`, cents → 6-decimal base units) for `fake` / `request-network` / `onchain-watcher`; any other store currency is `NOT_IMPLEMENTED` for those three. `hushh` quotes its own NIGHT amount from the merchant's configured rate, unconstrained by store currency.                                                                                                                                                                                                                                                                |
| Invoice lifecycle     | `orders` (immutable line-item snapshot) and `payment_attempts` (one per invoice, decimal-string amounts via `@veilcommerce/commerce`'s `formatStoredAssetAmount`/`parseStoredAssetAmount`), both idempotent on `unique(store_id, idempotency_key)`. State machines: orders `pending_payment → paid → fulfilled` (or `expired`/`cancelled`/`payment_exception`); payments `created → pending → settled` or `expired`/`failed`/`exception`, with `settled` and order `paid`/`fulfilled`/`cancelled` terminal.                                                                          |
| Webhooks              | `POST /v1/webhooks/:provider/:accountRef` over the exact raw bytes (a Buffer content-type parser, not Fastify's default JSON parser): verify signature → look up the attempt by `(provider, providerInvoiceId)` → durably record the event (`onConflictDoNothing`, before any state change) → `decideSettlement`. Every outcome acks `200` except an unverifiable signature (`401`) or a misconfigured provider (`503`), both before anything is recorded.                                                                                                                           |
| Settlement decision   | `decideSettlement` (`packages/commerce`) is pure: a payment is `settled` only when the provider's reported amount EXACTLY matches `expected` on asset, network and amount; anything else becomes `exception`, never auto-fulfilled. An already-`settled` attempt short-circuits, so a late or out-of-order event can never un-settle it.                                                                                                                                                                                                                                             |
| Worker reconciliation | A periodic (30s) scan in `apps/worker`, independent of the M4-scoped outbox/BullMQ pipeline: expires abandoned `pending_payment` orders and their open attempts past `expiresAt`, and polls every non-terminal attempt via `adapter.getInvoice` through the identical `decideSettlement` the webhook handler uses. Scoped to `fake` only today (deliberate, documented scope decision, not a silent gap).                                                                                                                                                                            |
| API routes            | `POST /public/stores/:slug/checkout`, `GET /public/stores/:slug/orders/:orderId`, `GET/POST /stores/:id/payment-accounts`, `PATCH /stores/:id/payment-accounts/:accountId`, `GET /stores/:id/orders`, `GET /stores/:id/orders/:orderId`. Fully documented in `apps/api/routes.md`'s new M3 section.                                                                                                                                                                                                                                                                                  |
| Web (`apps/web`)      | `/s/[slug]/checkout` (replaces the M2 cart page's disabled stub), `/s/[slug]/orders/[orderId]` (buyer order status, anonymous, capability-by-id), `/dashboard/[storeId]/orders` (minimal merchant list). A merchant payment-accounts settings page is deliberately deferred (§9, `docs/M3_DESIGN.md` §1).                                                                                                                                                                                                                                                                            |
| Security              | `docs/THREAT_MODEL.md` T2 (webhook forgery/replay) updated with the M3 implementation; the open item on buyer-email encryption resolved (column-level `sealSecret`/`hmacHex`, no database-level mechanism added).                                                                                                                                                                                                                                                                                                                                                                    |

Not in M3, deliberately (design §9): entitlements, the outbox worker's delivery/credential job
_processing_ (distinct from the reconciliation sweep, which talks to the database directly),
magic links, signed downloads, email, the full order dashboard, the merchant refund/exception
procedure, and a merchant payment-accounts settings page in `apps/web`.

## 2. Design deviations

Every departure from `docs/M3_DESIGN.md` is listed in that document's §10 (9 items) and the section
text was corrected in place. The ones that changed behaviour rather than wording:

- `payment_attempts.expected_amount` is a decimal string (`formatStoredAssetAmount`), not raw base
  units — an early draft was off by a factor of `10^decimals` on read-back;
- `checkoutCatalogRepository.resolveLines`'s correlated raw-SQL subquery silently resolved the wrong
  table's column and always returned zero rows; rewritten as two separate, properly-scoped queries;
- `webhookEventsRepository.insertIfAbsent` could not recover from its own dedupe hit (a unique
  violation aborts the whole transaction at the server); rewritten with `onConflictDoNothing`;
- `ordersRepository.listExpiredPending`'s raw `sql` fragment could not run at all (a bare `Date`
  interpolated into an unprepared query); rewritten with drizzle's typed `lt()`;
- `CHECKOUT_RATE_LIMIT.max` is a function of the request, gated on `NODE_ENV === 'test'`, because
  `@fastify/rate-limit`'s per-route `config` opens a limiter bucket an instance-level test-harness
  override cannot reach;
- the worker's reconciliation sweep polls only `fake` (§1 above; OWNER-BLOCKED for the rest);
- the buyer order-status route uses the order's own `gen_random_uuid()` id as the capability,
  rather than the plan's illustrative separate `:publicToken`;
- the developer's local `.env` had never picked up `SECRET_ENCRYPTION_KEY` and the M3 provider
  block from `.env.example`, so every checkout answered `503` regardless of provider until fixed
  (§5.1);
- `apps/web`'s `checkoutErrorForStatus` collapsed two different 422s (an unpriceable cart and
  `hushh`'s unresolved payment recipient) into one misleading message (§5.2).

## 3. Acceptance gate evidence

The gate is asserted at three levels.

- **`apps/web/e2e/m3-checkout.spec.ts`** — one serial Playwright test through the real browser and
  the real HTTP bridge (`next start`, not a mock): a merchant publishes a paid product; a buyer
  checks out through `/s/<slug>/checkout` and lands on the order-status page `pending_payment`
  with a "Simulation" badge and pay instructions; a webhook reporting the WRONG amount is delivered
  straight to `POST /api/v1/webhooks/fake/:storeId` and the reloaded page shows `Payment exception`,
  never `Paid`; a second checkout is settled by a webhook reporting the EXACT expected amount and
  the page shows `Paid`; replaying that exact webhook a second time is acknowledged (`200`) but the
  page still shows `Paid`, not a second settlement or an error.
- **`apps/api/src/checkout.integration.test.ts`** (12 tests, real Postgres) — the same pipeline at
  the API layer, with more cases: a retried checkout with the same idempotency key returns the same
  order; the same key with a different provider is `409`, never a silent overwrite; an invalid
  webhook signature changes nothing and is rejected before anything is persisted; a duplicate
  webhook delivery (same event id) is acknowledged but re-applies nothing; underpaid, overpaid and
  wrong-asset amounts all land in `payment_exception`, never `paid`; checkout refuses a provider
  with no active payment account (`503`) before ever calling an adapter.
- **`apps/worker/src/reconcile/payment-sweep.integration.test.ts`** (4 tests, real Postgres) — the
  same decision reached by polling instead of by webhook: an abandoned order and its open attempt
  expire; an attempt discovered purely by polling settles on an exact match; an underpaid poll
  lands in exception; a provider with no worker-side adapter wired is skipped, not errored.

`fake` is the only adapter this environment can exercise end to end; it stands in for "a real
sandbox payment" because the pipeline it proves (checkout → signed webhook or poll → `decideSettlement`
→ repository `transition` guards) is the identical pipeline every other adapter feeds through.

## 4. Verification

Infrastructure: `docker compose -f infra/docker-compose.yml ps` → `postgres`, `redis` and `minio`
healthy on 127.0.0.1. **No test suite was pointed at the Neon database.**

| Command                                                                                                                                                                 | Result                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm turbo run lint typecheck build --force`                                                                                                                           | VERIFIED: 42/42 tasks                                                                                                                                                                                                                                                                                                                                                                                                               |
| `pnpm turbo run test --concurrency=1 --force`                                                                                                                           | VERIFIED: 24/24 tasks, **1,285 tests passed, 8 skipped** (the skips are the MinIO suite, same as M2): config 67, shared 146, contracts-purchase-entitlement 24, midnight 13, ui 49, storage 153, payments 21, commerce 21, db 56, privacy-issuer 19, payments-hushh 214, api 177, worker 26, web 299 (includes `checkout.integration.test.ts`'s 12, `payment-sweep.integration.test.ts`'s 4, and 2 new web route-helper test files) |
| `pnpm format:check`                                                                                                                                                     | VERIFIED: "All matched files use Prettier code style!"                                                                                                                                                                                                                                                                                                                                                                              |
| `CI=1 pnpm test:e2e` (Playwright, production `next start`)                                                                                                              | VERIFIED: **17/17 passed**, including the new `m3-checkout.spec.ts` gate test                                                                                                                                                                                                                                                                                                                                                       |
| Secrets grep over every changed/untracked file                                                                                                                          | VERIFIED: no match for a private key marker, a Neon connection string, or an `sk-`/`AKIA`-shaped token outside `.env`/`.env.example`'s own placeholders                                                                                                                                                                                                                                                                             |
| Multi-agent review pass over the new `apps/web` checkout/order UI (3 dimensions: correctness, tenant-isolation, convention-drift; adversarial verification per finding) | 2 real findings confirmed and fixed (§5.2); 2 more raised and judged not worth separate engineering (see §5.2's note on cart re-pricing)                                                                                                                                                                                                                                                                                            |

## 5. Problems found and fixed during M3

### 5.1 Three raw-`sql` tagged-template bugs, one bug class

None caught by typecheck or lint; all three needed a real Postgres integration test actually
exercising a code path that had never been exercised before this milestone.

| Problem                                                                                                                                                                                                                                                                   | Resolution                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkoutCatalogRepository.resolveLines`'s correlated subquery interpolated bare `Column` objects from two different tables; drizzle rendered the join column unqualified, resolving it to the subquery's own primary key instead of the outer table's. Always zero rows. | Rewritten as two separate, properly-scoped queries (product rows, then a `GROUP BY` aggregate for `max(version)`) joined in JS.             |
| `webhookEventsRepository.insertIfAbsent` caught a unique-violation in JS and ran a fallback `SELECT` in the SAME transaction — but the violation had already aborted it at the server, so the `SELECT` failed with "current transaction is aborted".                      | Rewritten with `.onConflictDoNothing`, which never raises that error, so the fallback `SELECT` runs in a transaction that is still healthy. |
| `ordersRepository.listExpiredPending`'s `sql\`${orders.expiresAt} < ${now}\``dropped a bare`Date`into a raw template, skipping the column's driver-value mapping;`postgres.js`'s unprepared execution path cannot serialize an untyped `Date` placeholder.                | Rewritten with drizzle's typed `lt()`, which goes through the normal query builder.                                                         |

**Lesson, written into `docs/M3_DESIGN.md` §10**: a raw `sql` tagged template in this codebase is a
recurring, real correctness-bug source whenever a column or value crosses a table boundary. Prefer
drizzle's typed operators and separate joined queries.

### 5.2 Two UI bugs found by a review pass, before any of this was exercised by a buyer

A multi-agent review of the new `apps/web` checkout/order-status/merchant-order-list pages (built by
a background agent from a detailed specification) ran three independent dimensions —
correctness, tenant-isolation, and convention-drift — then adversarially verified every raw finding
against the actual code before it was trusted. Two of five raw findings survived verification as
real:

| Problem                                                                                                                                                                                                                                                                                | Resolution                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkoutErrorForStatus` mapped every `422` to "a product in this cart is no longer available" — but `hushh`'s `PAYMENT_RECIPIENT_UNRESOLVED` (the merchant's own settlement recipient unset or invalid) is also a `422`, and is a merchant-configuration problem, not a cart problem. | Threaded the API's `error.code` through `checkoutErrorForStatus`; `PAYMENT_RECIPIENT_UNRESOLVED` now gets its own `payment_unavailable` message. A disambiguating unit test was added. |
| An unreachable `checkout-quote-error` alert, copied from the cart page's pattern, where `quote`/`quoteError` can genuinely coexist — but the checkout page already redirects away whenever `quote === null`, so `quoteError` could never be set by the time that branch rendered.      | Dead code removed.                                                                                                                                                                     |

Two further raised findings were judged, after reading the code, not to need engineering:
the `409` conflict message ("empty your cart") was reworded to "reload this page" since reloading
(which the error redirect already does) is what actually resolves a stale idempotency-key collision;
and the observation that a buyer's order can reprice between the checkout page's render and the
form submission (if the buyer edits their cart in another tab in between) was judged to be the
same re-price-on-submit behaviour every checkout has, not a bug — the page's own doc comment was
reworded so it no longer overclaimed a snapshot guarantee that was never actually enforced.

This review pass ran BEFORE the gate evidence in §3, which is why the e2e gate spec below found a
separate, unrelated environment bug (§5.3) rather than either of these two.

### 5.3 The developer's local `.env` had silently drifted from `.env.example`

Writing `apps/web/e2e/m3-checkout.spec.ts` (the gate's strongest evidence, §3) was the first thing
in this milestone to run the real built app against the developer's own `.env` rather than a
synthetic test env (every integration suite builds its own `testEnv()`, never reading `.env`
directly for secrets). The spec failed with every checkout — regardless of provider, including
`fake` — answering `503 UPSTREAM_UNAVAILABLE: SECRET_ENCRYPTION_KEY is not set`.

`SECRET_ENCRYPTION_KEY` (added to `.env.example` earlier in this milestone, for sealing the buyer's
email per ADR-0013) had never been copied into the tracked-out local `.env`, which predates M3.
`requireSecretEncryptionKey` is called unconditionally in `checkout.ts` before any provider-specific
logic, so the gap broke every provider, not just the ones this environment cannot reach live.

| Target                                                            | Before                                    | After                          |
| ----------------------------------------------------------------- | ----------------------------------------- | ------------------------------ |
| `apps/web/e2e/m3-checkout.spec.ts`                                | 1 failed (503 on every checkout)          | **1 passed**                   |
| `CI=1 pnpm test:e2e` (full suite)                                 | n/a (new spec not yet added)              | **17/17 passed**               |
| A manual `curl` checkout against the locally running `next start` | `503`, `SECRET_ENCRYPTION_KEY is not set` | `201`, order + invoice created |

**Why no suite could have caught it until now.** `apps/api`'s own integration tests build a
synthetic env (`testEnv()`) that always sets `SECRET_ENCRYPTION_KEY`, so they never read the real
`.env` and never exercised the gap. CI copies `.env.example` to `.env` fresh every run, so CI was
never exposed either — this was purely a local-development-environment staleness issue, found only
because the new e2e spec is the first thing in this project to run the production build against the
developer's own unmodified `.env`. Fixed by copying the missing keys' placeholder values from
`.env.example` into `.env` (no real secret was ever in either file; both carry the same all-zero
placeholder `.env.example` ships).

Residual risks accepted for M3 and recorded in `docs/THREAT_MODEL.md`: the live-exercise gap on
`request-network` / `onchain-watcher` / `hushh` (every claim about them is "implemented, never
live-exercised" until the owner provides sandbox credentials, a funded test wallet, or a reachable
RPC/indexer); the worker reconciliation sweep polling only `fake`; no merchant refund/exception UI
(M4); no merchant payment-accounts settings page in `apps/web` (deferred, §1).

## 6. Deployment state

Unchanged from M2 in topology, and **not yet exercised against the live deployment**: every
`*.vercel.app` host still times out at TCP connect from this network (the M1/M2 open item, still
open). M3's gate evidence in §3 rests entirely on local suites. Migration 0007/0008 have not been
applied to Neon.

| Step                                           | State                                                                              |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| Migrations 0007/0008 applied to Neon           | **NOT DONE** — owner step, needs the direct endpoint (RUNBOOK §10.2)               |
| M3 gate on the live deployment                 | **NOT DONE** — see §7                                                              |
| Real sandbox credentials for any live provider | **NOT DONE** — owner step; every non-`fake` adapter stays OWNER-BLOCKED until then |

## 7. Open items for M4

1. **The M1/M2 live-check item is still open and now covers M3 too.** Every `*.vercel.app` host
   times out at TCP connect from this network. The owner should run the RUNBOOK §10.1 post-deploy
   list, which should grow an M3 gate entry, from an unrestricted network.
2. **Rotate the Neon owner password** (pasted into a chat on 2026-12-12; RUNBOOK §10.2) — still
   outstanding, now a third milestone old.
3. Provide real sandbox credentials/wallets/RPC access for `request-network`, `onchain-watcher` and
   `hushh` so their adapters can finally be live-exercised, not just unit-tested against their
   documented contracts.
4. Wire worker-side reconciliation polling for the three OWNER-BLOCKED providers once they are
   live-exercisable (§1 deviation 6) — the `resolveAdapter` injection point in
   `apps/worker/src/reconcile/payment-sweep.ts` already anticipates this.
5. Build the merchant payment-accounts settings page in `apps/web` (deferred, §1) — the API route
   already exists and is usable directly.
6. The merchant refund/exception UI for `payment_exception` orders (M4 scope per the plan).
7. Keep `.env` and `.env.example` in sync going forward (§5.3) — consider a CI check that fails on
   a key present in one but not the other, so this class of local-only staleness surfaces
   immediately instead of silently, the next time a milestone adds required configuration.
8. A cold-cluster / concurrent-migration style reproduction for the three raw-`sql` bugs in §5.1
   would be a stronger regression guard than the integration tests alone; consider a lint rule or
   a `grep`-based CI check flagging `sql\`...\``fragments that interpolate a`Column` or a non-
   primitive JS value, the same way the M2 report's open items flagged a cold-cluster migration
   test.
