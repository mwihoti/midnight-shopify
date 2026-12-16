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
