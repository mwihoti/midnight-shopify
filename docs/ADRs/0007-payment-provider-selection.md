# ADR-0007: Payment provider selection for the M3 USDC sandbox adapter

- Status: **Proposed — needs human confirmation** (see "Required confirmations")
- Date: 2026-12-10
- Deciders: project owner (human); drafted by the M0 research agent
- Supersedes: the provisional "Coinbase Payment Acceptance" candidate named in BUILD_MVP_PLAN.md §2 and §14
- Related: docs/spikes/payment-provider-spike.md (evidence and citations), plan §2, §6, §8 (M0 gate), §9, §11

## Context

The plan requires one real sandbox USDC adapter in M3, a fake adapter for deterministic tests, and a BTCPay Server adapter in P1. It names Coinbase Payment Acceptance as the candidate but insists that "Provider access, sandbox capabilities, country eligibility, merchant onboarding and settlement destination must be confirmed, not assumed." Hard constraints: the platform must not pool customer funds or hold merchant spending keys (§6); multi-merchant credentials belong in per-account secret storage (§11); no mainnet funds before provider onboarding, legal review and security gates (§1); the developer and first merchants are in Kenya (§9).

Research findings (details and sources in the spike):

1. **Coinbase Commerce**, the self-custodial and globally open product, shuts down on 2026-03-31. Its self-serve successor, **Coinbase Business**, is custodial (settles to the merchant's Coinbase account) and open only to US and Singapore legal entities after KYB; its Checkouts sandbox (Base Sepolia) requires an approved Business account. **CDP Payment Acceptance** is an enterprise PSP product ("enhanced due diligence, ~1 month", contact sales); sandbox credentials are issued only after onboarding. It does support merchant-direct settlement (USDC to an onchain address on Base), but adopting it makes VeilCommerce the PSP of record.
2. **Request Network** is non-custodial by construction (payer wallet to payee wallet), self-serve (wallet sign-in, Client ID), has a free Sepolia testnet with USDC, raw-body HMAC-SHA256 webhooks with delivery IDs and retries, documented 7-day link expiry, documented partial/overpayment semantics, platform-fee support, and a formal (provisioned-on-request) orchestrator model for multi-tenant platforms. It does not support Solana; its ToS/country page was not located; the fee is stated as "flat 0.9%" in one place and "read from `metadata.protocolFee`" in another.
3. **BTCPay Server** is free, self-hosted, non-custodial, testnet-ready, and has the best merchant-connect flow (interactive API-key authorization), but has no USDC support. It stays P1 for BTC/Lightning as planned.
4. **NOWPayments** (custodial by default, unmaintained sandbox, sorted-JSON HMAC-SHA512, buyers from EU/UK/US excluded by ToS), **Circle** (wallet infrastructure, not merchant checkout; dev-controlled wallets make the platform the custodian), **Sphere** (KYC-gated fiat ramps), **BoomFi** (custodial virtual accounts, platform holds merchant keys), **Loop Crypto** (shutting down 2026-02-13) and **DePay** (non-custodial but testable only with real mainnet funds) do not fit M3.
5. **MoonPay Commerce (ex-Helio)** is non-custodial with a partner API, but its own documentation contradicts itself on whether a no-mainnet-funds test environment exists.
6. **x402** with the CDP facilitator is non-custodial, testnet-capable and near-free, but requires an x402-capable buyer wallet and is optimised for API/agent payments.
7. **Kenya**: the Virtual Asset Service Providers Act 2025 (commenced 2025-11-04) and VASP Regulations 2026 (commenced 2026-07-22) license "Virtual Asset Payment Processor / payment gateway" activity under the Central Bank of Kenya for anyone operating "in or from Kenya"; the one-year transition window closed on 2026-11-04. This is a platform-level legal gate independent of provider choice and must be resolved before any mainnet payment (plan §9 already requires qualified review).

## Decision

1. **Primary M3 sandbox adapter: Request Network API on the Sepolia testnet** (`provider = "request-network"`).
   - Settlement destination is always a merchant-owned payee destination (wallet + chain + token); the platform never holds funds or keys.
   - Adapter rules: pin `chainId` to Sepolia (11155111) in every non-production environment and refuse to start otherwise; verify `x-request-network-signature` with HMAC-SHA256 over the raw request body; dedupe on `x-request-network-delivery` and `requestId` via `webhook_events`; treat `payment.confirmed` as the only settlement signal; store the live `metadata.protocolFee` on `payment_attempts`; map `partially_paid`, expiry (7 days) and cross-chain `PENDING` states into the plan §6 exception flow, never automatic fulfilment.
   - Merchant connect model for M3: merchant pastes their (non-secret) Request Client ID; the platform registers the webhook with it and stores the returned per-account webhook secret encrypted in `payment_accounts`. Upgrade path: request orchestrator provisioning and use hosted onboarding (`client-id-link-intents`) so merchants connect a wallet instead of copying identifiers.
2. **Fallback adapter: direct on-chain USDC watcher on Base Sepolia** (`provider = "onchain-watcher"`, UI label "DIRECT ON-CHAIN WATCHER — no provider").
   - Used if Request Network access, terms or testnet behaviour block M3. Scope: exact-amount settlement only, unique minor-unit amount per open invoice for binding, two independent RPC sources, configurable confirmation depth, all mismatches (partial, over, late, wrong token/chain) to the exception queue. No refunds (no keys).
3. **Fake adapter** remains the deterministic test double and is labelled "SIMULATION" everywhere it is visible.
4. **Coinbase is parked, not rejected.** If the human has or forms a US or Singapore entity, the Coinbase Business Checkouts sandbox is an acceptable alternative sandbox (custodial per merchant). CDP Payment Acceptance with wallet-target settlement is the production PSP candidate to re-evaluate after enterprise onboarding and the Kenya VASP legal review.
5. **P1 BTC/Lightning: BTCPay Server Greenfield**, as planned. Its interactive authorization flow (`/api-keys/authorize` with `selectiveStores`, `strict`, state-bound redirect) is the reference design for the `/dashboard/[storeId]/payments` connect UX.
6. **Standing rule (plan §2, verbatim):** "If the selected provider is unavailable, document and choose a supported alternative before declaring payment integration complete." The M3 acceptance gate ("Real sandbox payment settles; invalid/duplicate webhooks and incorrect amounts cannot fulfill") is not met by the fake adapter alone.

## Consequences

Positive:

- M3 can start without any KYB, country approval, mainnet funds or sales process; testnet USDC is free (Request Sepolia faucet tokens / Circle faucet for Base Sepolia).
- The adapter interface (`createInvoice`, `verifyWebhook`, `getInvoice`) stays provider-neutral; the fallback and future Coinbase/x402 adapters implement the same contract.
- Non-custodial settlement is preserved in both primary and fallback paths, matching the plan's trust boundary and reducing (not eliminating) licensing exposure.

Negative / risks:

- Request Network has no Solana support and only one testnet (Sepolia); Base-mainnet behaviour is not exercised in sandbox.
- Protocol fee is payer-borne by default and may change; the adapter must display the live fee to buyers and store it per attempt.
- Multi-tenant hosted onboarding depends on Request provisioning an orchestrator account; until then merchants copy a Client ID.
- Any provider API key, including Request's, can create mainnet requests; environment guards and startup validation (plan §11) are mandatory.
- The in-house watcher moves all correctness risk (binding, finality, RPC trust) onto us; it is deliberately scope-limited.
- Choosing a non-Coinbase primary departs from the plan's named candidate; the plan itself anticipated this (§2 last sentence, §14 "The provider ... remain[s] a feasibility gate[]").

## Required confirmations (human)

- [ ] Sign in to dashboard.request.network with a development wallet, confirm Client ID and Sepolia USDC destination creation, read the live `metadata.protocolFee`, locate and accept the Terms of Service, and confirm no Kenya restriction.
- [ ] Choose the M3 connect model (paste Client ID vs orchestrator hosted onboarding) and decide whether to contact Request Network for orchestrator provisioning.
- [ ] State whether a US/SG legal entity exists or is planned (determines whether Coinbase Business / Payment Acceptance are reachable) and whether to email coinbase.payments@coinbase.com about Payment Acceptance eligibility.
- [ ] Engage Kenyan counsel on VASP Act 2025 / Regulations 2026 classification before any mainnet payment; record the outcome in a follow-up ADR.
- [ ] Confirm settlement policy: one merchant-owned wallet address per store, no platform-controlled wallets, platform fee collection deferred until legal review (plan §6, §12).

## Alternatives considered

| Alternative                 | Why not primary                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| CDP Payment Acceptance      | Enterprise onboarding (~1 month EDD), sandbox gated on onboarding, eligibility for Kenya unpublished, platform becomes PSP of record |
| Coinbase Business Checkouts | Custodial; US/SG entities only; one account per merchant                                                                             |
| MoonPay Commerce            | Non-custodial and partner API exist, but test environment status contradictory; partner access by approval                           |
| DePay                       | Non-custodial, but no testnet; testing requires mainnet funds                                                                        |
| x402 (CDP facilitator)      | Non-custodial and testnet-ready, but buyer-side wallet/client requirements and API-centric UX; revisit                               |
| NOWPayments                 | Custodial by default, stale sandbox, intermediary addresses, sorted-JSON HMAC, ToS excludes EU/UK/US buyers                          |
| Circle Wallets / CPN        | Not a merchant checkout; dev-controlled wallets make the platform the custodian                                                      |
| Sphere, BoomFi              | KYC-gated ramps / custodial virtual accounts                                                                                         |
| Loop Crypto                 | Shutting down 2026-02-13                                                                                                             |
| BTCPay Server               | No USDC; retained for P1 BTC/Lightning                                                                                               |

## Follow-ups

- ADR-00xx: outcome of Kenya VASP legal review and resulting production provider decision.
- M3 task list: `request-network` adapter, `onchain-watcher` adapter skeleton (fallback), environment guards (`PAYMENT_PROVIDER`, chain pinning), `payment_accounts` connect UX modelled on BTCPay authorization flow.
