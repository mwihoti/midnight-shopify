# ADR-0003: USDC-first, merchant-direct settlement; no custody, no pooling

- Status: Accepted (proposed in plan, pending explicit confirmation)
- Date: 2026-12-10
- Deciders: project owner (human); drafted by the M0 docs agent from BUILD_MVP_PLAN.md
- Related: plan §1, §2 (USDC adapter, P1 BTCPay), §6 (payment flow, adapter contract), §9, §11,
  §14; ADR-0007 (provider selection); docs/spikes/payment-provider-spike.md

## Context

Plan §1 forbids building "a token, exchange, custody wallet, fiat conversion service, bridge,
escrow" and states "No mainnet funds until provider onboarding, legal review and security gates
pass". Plan §6 requires that "The platform must not pool customer funds or store merchant spending
keys", and §11 requires per-merchant provider credentials in per-account secret storage rather
than one global key. Plan §2 names USDC via a merchant-direct provider as the P0 adapter and
BTC/Lightning via BTCPay Server as P1.

The M0 provider spike (ADR-0007) found that the plan's named candidate, Coinbase Payment
Acceptance, is not usable as a self-serve sandbox and proposes Request Network on Sepolia as the
M3 primary with an in-house on-chain watcher as fallback. That ADR selects the provider; this ADR
records the settlement model that any provider must satisfy.

## Decision

1. **USDC first.** The first real adapter accepts USDC on a test network (sandbox) and the
   platform's price model is fiat minor units (integer) with crypto amounts stored as integer base
   units or exact decimals (plan §4). BTC/Lightning via BTCPay Server is P1; other assets need a
   new ADR.
2. **Merchant-direct settlement.** Every invoice is created against a merchant-owned payment
   account (`payment_accounts`: provider, external merchant account ref, encrypted secret ref).
   Funds move from buyer to the merchant's provider account or wallet. The platform never holds,
   forwards, sweeps or pools customer funds and never stores merchant spending keys.
3. **The payment provider is the settlement authority** (plan §2). The platform records what the
   provider's authenticated webhook and authoritative invoice lookup say; a browser redirect is
   never evidence of payment (plan §6 step 3).
4. **Adapter contract** is the plan §6 interface (`createInvoice`, `verifyWebhook`, `getInvoice`),
   implemented in `packages/payments`. A visibly labelled **SIMULATION** fake adapter exists for
   deterministic tests and is refused in production by the env guard (`packages/config`).
5. **No production money in the MVP.** `APP_ENV=production` plus `ALLOW_PRODUCTION_PAYMENTS=true`
   are both required for any live provider configuration, and that switch is not to be flipped
   before the plan §9 legal/security gates and ADR-0007 confirmations are complete.
6. **Platform fees/billing are deferred** pending legal and provider review (plan §6, §12).

## Consequences

Positive:

- Non-custodial design keeps the platform out of the money flow, which simplifies the threat
  model (no hot wallets to drain) and reduces, without eliminating, licensing exposure
  (ADR-0007 notes the Kenya VASP Act 2025 gate).
- Provider-neutral adapter interface allows swapping Request Network, the on-chain watcher,
  Coinbase or BTCPay without touching checkout code.

Negative:

- Refunds depend on the provider or the merchant; the platform cannot refund on a merchant's
  behalf. Refund procedure is manual in M4 (plan §6 step 8).
- Exception handling (partial, excess, late, wrong-chain, duplicate payments) lands on us and is
  routed to a documented exception flow, never automatic fulfilment (plan §6 step 4).
- Every provider API key can create mainnet invoices; environment guards must be tested.

## Alternatives considered

| Alternative                                | Why not                                                                     |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| Platform-custodied wallet, periodic payout | Custody; forbidden by plan §1/§6; heavy licensing                           |
| Fiat card processor first                  | Not the product hypothesis; crypto access is the merchant pain being tested |
| BTC/Lightning first                        | Smaller stablecoin-priced catalogue fit; stays P1 (BTCPay)                  |
| Multi-asset from day 1                     | Multiplies reconciliation and exception cases before one path is proven     |

## Required confirmations

- [ ] Project owner confirms USDC-first and the no-custody settlement model (plan §14).
- [ ] Project owner confirms the provider choice and legal gates in ADR-0007.

## Follow-ups

- M3 implements the adapter interface, fake adapter and one real sandbox adapter per ADR-0007.
- Reconciliation job and exception queue (plan §6 step 8) in M3/M4.
