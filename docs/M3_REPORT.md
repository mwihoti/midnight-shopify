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
