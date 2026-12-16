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

