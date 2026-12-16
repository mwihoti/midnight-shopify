# M3 design: checkout, payments and reconciliation

Status: as-built contract for milestone M3 (plan §8). Extends ADR-0007 (USDC sandbox adapter
decisions) and ADR-0009 (Hushh/Midnight payment adapter). Folded into `docs/M3_REPORT.md` at gate
close, the way `docs/M2_DESIGN.md` was folded into `docs/M2_REPORT.md`.

M3 acceptance gate (plan §8): **real sandbox payment settles; invalid/duplicate webhooks and
incorrect amounts cannot fulfill.**

Live-exercise gap, stated once here rather than scattered: `request-network`, `onchain-watcher` and
`hushh` are built fully and correctly against their documented contracts, but none of the three has
ever been exercised against a live API, RPC endpoint or Midnight indexer in this environment
(OWNER-BLOCKED: no sandbox credentials, no funded test wallet, no reachable RPC/indexer). Every
claim below about those three adapters is "implemented, never live-exercised" unless stated
otherwise. `fake` — a visibly labelled SIMULATION, never a provider — is the only adapter this
environment can run end to end, and it is what proves the gate (§5).

---

## 1. Scope

In scope: the `PaymentAdapter` interface and four implementations (`fake`, `request-network`,
`onchain-watcher`, `hushh`); server-side pricing (USDC 1:1 from a USD-priced store, or Hushh's own
NIGHT quote); the order/payment-attempt invoice lifecycle; signed webhook ingress; a worker-side
reconciliation sweep for missed webhooks and abandoned checkouts; a minimal buyer checkout page,
buyer order-status page and merchant order list in `apps/web`.

Out of scope, owned by M4 (plan §8, restated so M3 does not drift into it): entitlements, the
outbox **worker** (BullMQ job _processing_ for delivery/credential queues — distinct from the
reconciliation sweep below, which talks to the database directly and was never routed through the
outbox at all, since it is a periodic scan, not work tied to one business-event write), magic
links, signed downloads, email, the full order dashboard and the exception/refund procedure. A
merchant payment-accounts _settings page_ in `apps/web` is also deferred: the API route
(`routes/v1/payment-accounts.ts`) already exists and is usable directly, but building a UI for
providers that cannot be live-exercised in this environment (§ above) was judged lower value than
the buyer-facing flow; recorded as a deliberate scope decision, not a silent gap.

## 2. Adapter contract (`packages/payments`)

```ts
interface PaymentAdapter {
  readonly provider: PaymentProviderId;
  readonly isSimulation: boolean;
  createInvoice(input: InvoiceInput, idempotencyKey: string): Promise<Invoice>;
  verifyWebhook(
    rawBody: Uint8Array,
    headers: Record<string, string>,
    accountRef: string,
  ): Promise<VerifiedEvent>;
  getInvoice(accountRef: string, invoiceId: string): Promise<InvoiceStatus>;
}
```

Amounts are always `{ asset, network, amountBaseUnits: bigint, decimals }` — integer base units,
never a float. `createInvoice` is the one external side effect in the whole checkout path; webhook
ingress and the reconciliation sweep both normalize whatever the provider says into the SAME
`decideSettlement` decision (§6), so "discovered by webhook" and "discovered by polling" are the
same correctness path with two different triggers.

| Provider          | Settlement discovery                                                                | Live-exercised here?      |
| ----------------- | ----------------------------------------------------------------------------------- | ------------------------- |
| `fake`            | signed webhook (simulation only)                                                    | yes — the gate's evidence |
| `request-network` | webhook (Request Network API, Sepolia)                                              | no — OWNER-BLOCKED        |
| `onchain-watcher` | polling only, no webhooks at all (two independent RPC sources, ADR-0007 decision 2) | no — OWNER-BLOCKED        |
| `hushh`           | polling only, no webhooks at all (chain-watched, Midnight testnets)                 | no — OWNER-BLOCKED        |

`fake` has no `payment_accounts` row — `payment_attempts.payment_account_id` is "null only for the
labelled fake simulation adapter, which has no merchant account" (schema comment). Its `accountRef`
is the store's own id, a convention shared by `routes/v1/checkout.ts`, `routes/v1/webhooks.ts` and
the worker's reconciliation sweep. `fake.getInvoice` only ever discovers `expired` or `created` — it
has no ledger, so settlement is always driven externally by `signFakeWebhookPayload`, exactly like a
real provider whose only notification channel is its webhook (file header, `packages/payments/src/fake.ts`).

## 3. Pricing

M3 ships USD stores 1:1 with USDC (`totalMinor * 10_000n` — ISO-4217 cents to USDC's 6 decimals) for
`fake`, `request-network` and `onchain-watcher`; any other store currency is `NOT_IMPLEMENTED` for
those three (ADR-0007). `hushh` has no such restriction: it sends `amountBaseUnits: 0n` ("quote for
me") and the adapter returns the real NIGHT amount from the merchant's configured rate (`quoteNight`).

## 4. Database (`packages/db`), migrations `0007`/`0008`

`payment_accounts` (one active row per store+provider, sealed secret via `sealSecret`/`openSecret`),
`payment_attempts` (one per invoice; `expected_amount`/`settled_amount` are `numeric(38,18)` storing
a DECIMAL STRING, not raw base units — `formatStoredAssetAmount`/`parseStoredAssetAmount` in
`@veilcommerce/commerce` convert; see §7 deviation 1 for a bug this distinction caught), `orders` /
`order_items` (immutable line-item snapshot, written atomically with the order), `webhook_events`
(durable `(provider, accountRef, eventId)` dedupe ledger, written before any state change).

State machines (`packages/shared/src/states.ts`): orders `pending_payment → paid → fulfilled` (or
`expired`, `cancelled`, `payment_exception`); payments `created → pending → settled` or
`expired/failed/exception`. `settled` and `fulfilled`/`cancelled` are terminal — `PAYMENT_TRANSITIONS.settled
= []`, so a settled attempt can never regress regardless of what a later webhook or poll reports.

Idempotency: `orders`/`payment_attempts` each carry `unique(store_id, idempotency_key)`. Checkout
pre-generates both rows' ids via `randomUUID()` client-side (before either row exists), because the
adapter call that needs them is an external side effect that must not run inside the transaction
that persists its result.

`checkoutCatalogRepository.resolveLines` resolves a published product plus its current verified
asset version for `order_items.asset_version` — see §7 deviation 2 for a real correctness bug found
and fixed here.

## 5. API (`apps/api/src/routes/v1`)

- `POST /public/stores/:slug/checkout` — validates the cart (reusing `cart/quote`'s pricing and
  leak-nothing error mapping), resolves the store's active payment account (none needed for `fake`),
  calls `adapter.createInvoice`, persists `orders` + `payment_attempts` atomically. A retry with the
  same idempotency key returns the pair already on record; the same key with a different provider is
  `409 IDEMPOTENCY_CONFLICT`, never a silent overwrite.
- `POST /webhooks/:provider/:accountRef` — resolves the account (skipped for `fake`), authenticates
  the raw body (`adapter.verifyWebhook`), looks up the attempt by the globally-unique
  `(provider, providerInvoiceId)` (this is also where `storeId` comes from for everything
  downstream — never the path or a header), durably records the event BEFORE any state change
  (`webhookEventsRepository.insertIfAbsent`), then applies `decideSettlement`. Every outcome —
  settled, exception, unmatched, duplicate — still acknowledges `200`; only an unverifiable
  signature (`401`) or a misconfigured provider (`503`) answers with an error, both before step 4
  ever durably records anything.
- `GET /public/stores/:slug/orders/:orderId` — buyer order status, same `CheckoutResultDto` shape as
  checkout's own `201` so a reloaded page still shows pay instructions; projects the MOST RECENT
  attempt.
- `GET /stores/:id/orders`, `GET /stores/:id/orders/:orderId` — merchant list/detail.

## 6. Settlement decision (`packages/commerce/src/settlement.ts`)

`decideSettlement(attempt, report)` is pure — it never touches the database. `report` is normalized
the same way whether it came from a webhook (`VerifiedEvent`) or a poll (`InvoiceStatus`): `{ state,
received? }`. The one rule this function exists to make impossible to get wrong (the gate's
"incorrect amounts cannot fulfill" half): a payment is `settled` ONLY when the provider's reported
`received` amount EXACTLY matches `expected` on asset, network and amount. Partial, excess,
wrong-asset and wrong-network payments are never fulfilled automatically; they become `exception`
(`payment_exception` on the order) for an operator to resolve. An already-`settled` attempt
short-circuits before even computing a desired state, so a late or out-of-order event can never
un-settle it. The caller (`routes/v1/webhooks.ts` and the worker's reconciliation sweep) applies the
decision through `paymentAttemptsRepository.transition` / `ordersRepository.transition`, which
re-enforce the same guard at write time.

## 7. Worker reconciliation sweep (`apps/worker/src/reconcile/payment-sweep.ts`)

Plan §8 lists "reconciliation" as M3 scope, separately from M4's "outbox worker" — and
`onchain-watcher`/`hushh` have no webhooks at all, so without a polling sweep their payments could
never settle regardless of live-exercise status. The sweep is a periodic scan against the real
database, independent of the transactional outbox/BullMQ pipeline (there is no single business-event
write for an outbox row to dedupe against a periodic scan).

Two passes, run every `RECONCILIATION_INTERVAL_MS` (30s) from `apps/worker/src/index.ts`:

1. **Expired orders** (`ordersRepository.listExpiredPending`) — a `pending_payment` order past its
   own `expiresAt` moves to `expired`, and any payment attempt under it still `created`/`pending`
   moves to `expired` with it. Pure timeout, no adapter call.
2. **Non-terminal attempts** (`paymentAttemptsRepository.listForReconciliation`) — polled through
   `adapter.getInvoice` and the exact same `decideSettlement` the webhook handler applies.
   `resolveAdapter(attempt)` is injected so the sweep module carries no env/account-resolution logic
   of its own; today it resolves only `fake` (the one provider this environment can actually run).
   Every other provider is skipped and logged once, not treated as an error — the §1 live-exercise
   gap applies here identically to the adapters' own status.

## 8. Web (`apps/web`)

- `/s/[slug]/checkout` — replaces the M2 cart page's disabled "Checkout — not available yet" stub.
  Collects the buyer's email and a provider (defaulting to `fake`), posts to checkout, and on
  success redirects to the order-status page.
- `/s/[slug]/orders/[orderId]` — buyer order status; renders pay instructions / pay-to address only
  while the order is `pending_payment`; `notFound()` for an unknown order, byte-identical to the API.
- `/dashboard/[storeId]/orders` — minimal merchant order list.

## 9. Out of scope for M3 (explicitly)

Entitlements, downloads, email, the outbox worker's delivery/credential job processing, the merchant
refund/exception UI (M4). Midnight credential claim beyond Hushh's own payment settlement (M5). A
merchant payment-accounts settings page in `apps/web` (deferred, §1).

## 10. Deviations recorded during implementation

Where the code departs from an earlier assumption, the code is right; the departures are listed
here, and `docs/M3_REPORT.md` §2 points at this section.

1. **`payment_attempts.expected_amount` is a decimal string, not raw base units.** An early draft of
   `checkout.ts` stored `invoice.expected.amountBaseUnits.toString()` directly — e.g. `"10000000"`
   for 10 USDC — which `decimalToMinor` would reinterpret on read-back as the decimal number
   10,000,000 and multiply by `10^decimals` again, off by a factor of `10^decimals`. Fixed to
   `formatStoredAssetAmount(invoice.expected)`, which correctly emits `"10.000000"`. Caught by
   manual tracing before any test exercised the path, not by a test failure.
2. **`checkoutCatalogRepository.resolveLines` could never see a verified asset.** Its original
   correlated subquery used a raw `sql` tagged template interpolating `Column` objects from two
   different tables (`products` outer, `product_assets` subquery); drizzle renders a bare `Column`
   interpolation as ONLY its column name, with no table qualifier, so `${productAssets.productId} =
${products.id}` inside a subquery whose own `FROM` is `product_assets` resolved the right-hand
   side to `product_assets.id` (its own primary key) instead of the outer `products.id` — a silent
   correlation bug, not a syntax error, that made the subquery always return zero rows. Rewritten as
   two separate, properly-scoped queries (product rows, then a `GROUP BY` aggregate for `max(version)`
   per product) joined in JS. Found by actually running `checkout.integration.test.ts` — the first
   test ever to exercise this function.
3. **`webhookEventsRepository.insertIfAbsent` could not recover from its own dedupe hit.** It caught
   the unique-constraint violation in JS and then ran a plain `SELECT` to fetch the existing row —
   but `scope.tx` is a real Postgres transaction, and a unique-violation error aborts it at the
   server; every statement after, including that `SELECT`, failed with "current transaction is
   aborted" instead of returning the row. Rewritten to use `onConflictDoNothing`, which never raises
   that error, so the fallback `SELECT` runs in a transaction that is still healthy. Found by running
   the duplicate-delivery integration test.
4. **`ordersRepository.listExpiredPending`'s raw `sql` fragment could not run at all.** `sql\`${orders.expiresAt}
   < ${now}\``dropped a bare`Date`into a raw template, skipping the column's driver-value mapping;`postgres.js`'s unprepared execution path cannot serialize an untyped `Date`placeholder ("the
\"string\" argument must be of type string ... Received an instance of Date"). Rewritten with
drizzle's typed`lt()`, which goes through the normal query builder. Found by running the worker's
reconciliation sweep integration test — the first exercise of this function since it was written.
(Deviations 2–4 are the same class of bug: a raw `sql` tagged template bypassing drizzle's
   type-safe column/value mapping. None of the three was caught by typecheck or lint; all three
   needed a real Postgres integration test actually exercising the code path.)
5. **`CHECKOUT_RATE_LIMIT.max` is a function of the request, not a plain number.**
   `@fastify/rate-limit`'s per-route `config` opens an independent limiter bucket that an
   instance-level `buildServer({ rateLimit })` override (every integration suite's "raise the
   ceiling for this test run" mechanism) cannot reach. Gated on `request.server.env.NODE_ENV ===
'test'`, the same relaxation convention `packages/config/src/env.ts` already uses for the
   non-durable storage guard.
6. **The reconciliation sweep polls only `fake`.** §1/§7: the other three adapters' worker-side
   polling wiring (building a correctly-scoped adapter per attempt's historical `payment_accounts`
   row) is real engineering that cannot be verified against anything live in this environment; it is
   OWNER-BLOCKED follow-up, tracked alongside each adapter's own live-exercise gap rather than built
   speculatively.
7. **The buyer order-status route is `GET /public/stores/:slug/orders/:orderId`, not
   `GET /orders/:publicToken`** as the plan's illustrative route table has it. The order id IS the
   capability: it is `gen_random_uuid()` (128 bits, not sequential), so knowing it is already
   equivalent to holding an opaque bearer token — a separate token column would duplicate the same
   property under a different name. `routes.md` is corrected to match.
8. **The developer's own `.env` had never been synced with `.env.example`'s M3 additions.**
   `SECRET_ENCRYPTION_KEY` (and the `REQUEST_NETWORK_*` / `ONCHAIN_WATCHER_*` / `HUSHH_*` block)
   exist in `.env.example` but were missing from the tracked-out, gitignored local `.env` this
   session has been running against — so `POST .../checkout` answered `503 UPSTREAM_UNAVAILABLE`
   ("SECRET_ENCRYPTION_KEY is not set") for every provider, including `fake`, since checkout seals
   the buyer's email (ADR-0013) before any provider-specific logic runs. Found when the new M3
   Playwright gate spec (`apps/web/e2e/m3-checkout.spec.ts`, `docs/M3_REPORT.md` §3) failed against
   the real dev server, not against any mocked environment. Fixed by copying the missing keys'
   placeholder values from `.env.example` into `.env` (CI already does the equivalent via
   `cp .env.example .env`, so CI was never affected).
9. **`apps/web`'s `checkoutErrorForStatus` collapsed two different 422s into one misleading
   message.** `POST .../checkout` answers 422 both for the ordinary cart-quote case
   (`UNPROCESSABLE`, "a product is no longer on sale") and for `hushh`'s
   `PAYMENT_RECIPIENT_UNRESOLVED` (the merchant's own `.night` settlement recipient is unset or
   invalid) — a merchant-configuration problem, not a cart problem. Mapping on HTTP status alone
   sent a buyer who picked Hushh back to "fix your cart" for a cart that was never the issue. Fixed
   by threading the API's `error.code` through `checkoutErrorForStatus` so `PAYMENT_RECIPIENT_UNRESOLVED`
   gets its own `payment_unavailable` message. Found by a multi-agent review pass over the new web UI
   before this milestone closed, not by a test; a disambiguating unit test was added alongside the
   fix. The same pass also found and removed one unreachable `quoteError` alert left over from a
   pattern copied off the cart page (the checkout page redirects away before that branch could ever
   render) and reworded the 409 `conflict` message, which told a buyer to "empty your cart" for a
   stale-idempotency-key collision that reloading the page (which the redirect already does) fixes
   on its own.
