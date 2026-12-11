# ADR-0002: Digital products only for the MVP

- Status: Accepted (proposed in plan, pending explicit confirmation)
- Date: 2026-12-10
- Deciders: project owner (human); drafted by the M0 docs agent from BUILD_MVP_PLAN.md
- Related: plan §1 (Priorities), §4 (product_assets, entitlements, download_tokens), §6 (step 6),
  §8 (M2, M4), §12 (printable-PDF dogfood store), §14

## Context

Plan §1 puts digital products at P0 and "Physical products, logistics, inventory" at P2. The
success scenario is a $5 PDF: a buyer pays, receives an authenticated download link and may
optionally claim a Midnight entitlement. The initial dogfood store (plan §12) sells printable PDFs.
Initial users are digital creators, independent software developers and Web3 merchants.

Digital goods also fit the entitlement model directly: an entitlement is "the right to download
asset version N of product P", which maps one-to-one onto the Midnight commitment (plan §7) and
onto signed short-lived download URLs (plan §6 step 6).

## Decision

The MVP sells digital products only. Concretely:

- `products` carry a price and one or more `product_assets` stored in a private bucket; there is
  no inventory, shipping address, weight, tax class or fulfilment carrier in the schema (plan §4).
- Delivery means: create one `entitlement` per purchased item, then issue `download_tokens` and
  short-lived signed URLs after an authorisation check (plan §6 steps 5-6).
- "A downloaded file cannot be remotely recalled" (plan §6) is accepted and documented; refunds
  revoke future access only (plan §6 step 8).
- Physical goods, shipping, inventory and logistics are out of scope until P2 and would require a
  new ADR plus schema changes (addresses, fulfilment states, tax).

## Consequences

Positive:

- Smaller schema and state machine; no tax/shipping/address PII to protect beyond the buyer email.
- The whole purchase-to-entitlement path can be tested end to end with a single PDF (plan §10).

Negative:

- Excludes merchants selling physical goods from the pilot; the plan §12 interviews must account
  for that selection bias.
- Buyer email is still PII and must be encrypted where needed (plan §4 orders); digital-only does
  not remove privacy obligations.

Neutral:

- Subscriptions and software licence verification (plan §12 fallback) remain compatible with the
  entitlement model and can be added without physical fulfilment.

## Alternatives considered

| Alternative                   | Why not (now)                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------- |
| Digital + physical from day 1 | Inventory, shipping, taxes and carrier integrations dominate the work; P2 in plan |
| Services / bookings           | Different delivery semantics; not in plan                                         |

## Required confirmations

- [ ] Project owner confirms digital-only scope for M1-M6 (plan §14 lists it as unconfirmed).

## Follow-ups

- M2 (product CRUD, private upload/quarantine, asset versions) and M4 (entitlements, signed
  downloads) implement this decision.
- Upload limits, type allow-list and malware quarantine (plan §5) are specified in
  docs/THREAT_MODEL.md and implemented in M2.
