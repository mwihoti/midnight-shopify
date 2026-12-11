# ADR-0005: Optional Midnight wallet and issuer-attested purchase proofs (not private settlement)

- Status: Accepted (proposed in plan, pending explicit confirmation)
- Date: 2026-12-10
- Deciders: project owner (human); drafted by the M0 docs agent from BUILD_MVP_PLAN.md
- Related: plan §1 (success scenario), §2 (trust statement), §6 step 7, §7 (Midnight purchase
  entitlement design), §8 (M5), §14; ADR-0008; docs/spikes/midnight-research.md §7

## Context

Plan §1's success scenario has the buyer "check out without a required Midnight wallet" and then
"optionally connect a Midnight wallet to obtain and prove a purchase entitlement". Plan §6 step 7
makes the credential claim separate from delivery: "payment success does not depend on wallet
installation or proof-server uptime". Plan §14 lists both "optional Midnight wallet" and
"issuer-attested purchase proofs rather than private settlement" as unconfirmed decisions.

The M0 Midnight spike (docs/spikes/midnight-research.md §7) verified that commitments,
nullifiers, Merkle membership and issuer-gated writes are supported by Compact 0.29 / ledger 9,
and that off-chain verification of a standalone Midnight proof by a third party is **not** a
supported product feature: proofs are verified by the network when a transaction is included.
The plan's §7 fallback clause ("implement a documented supported transaction/circuit-based
verification flow") therefore applies.

## Decision

1. **Wallet is optional.** Buying, paying and downloading never require a Midnight wallet, the
   proof server or the chain to be available. The claim flow (`/account/credentials`,
   `POST /entitlements/:id/credential-claim`) is a separate, later step.
2. **Issuer-attested, not private settlement.** Settlement happens at the payment provider
   (ADR-0003). Midnight is an entitlement/privacy layer: after verified settlement and ownership
   checks, an authorised platform issuer records an opaque commitment on a Compact contract. The
   contract cannot verify an external USDC payment; it trusts the issuer.
3. **Trust boundary (plan §7, adopted verbatim in spirit):** a buyer can prove a valid, unrevoked
   merchant-issued purchase entitlement for a product or scope without exposing their email, exact
   price, external payment transaction or unrelated order history to the verifier. The
   merchant/payment service necessarily knows its own order. Public chain metadata, timing and
   issuer identity can still leak correlations. **We do not claim anonymity, invisible payments or
   trustless cross-chain settlement.** "Never claim an on-chain payment is private merely because a
   receipt is private" (plan §2).
4. **One platform issuer with explicit merchant scope** is acceptable for the pilot;
   merchant-controlled issuers are future work (plan §7). Issuer keys live in the isolated
   `apps/privacy-issuer` service and secret storage (`ISSUER_SECRET_REF`), never in the API or
   browser.
5. **Verification is transaction-based.** Per the spike, `proveEntitlement` is a state-changing
   transaction (nullifier insert bound to scope, verifier and a fresh challenge) rather than a
   locally verified proof. Costs, confirmation latency and public metadata (contract address,
   circuit name, timing) are documented limits, not bugs.
6. **No PII on chain.** Only domain-separated commitments and hashes are inserted; order IDs,
   emails, amounts, SKUs and payment hashes never appear in public ledger state. Tests must walk
   the public ledger to prove this (plan §7 contract tests).
7. **Test networks only.** Local `undeployed` devnet first, then a Midnight public test network
   (the spike recommends `preview`; `preprod` needs a Blockfrost token). Mainnet is out of scope and
   refused by the env guard in `packages/config`.

## Consequences

Positive:

- Checkout availability does not depend on Midnight infrastructure; M3/M4 ship before M5.
- Honest marketing: the privacy property is precise and testable.
- Issuer trust is explicit, so key rotation, revocation and abuse policies can be written down
  (docs/THREAT_MODEL.md) instead of hand-waved.

Negative:

- A compromised issuer key can mint entitlements; mitigations are isolation, rotation
  (`rotateOwner` pattern), capped retries and reconciliation by commitment (plan §7).
- The holder secret lives in buyer-controlled private state; loss means authenticated
  revocation and reissue, not recovery (plan §7).
- Each proof is an on-chain transaction paid in test DUST; UX must show pending/confirmed states.

## Alternatives considered

| Alternative                              | Why not                                                                           |
| ---------------------------------------- | --------------------------------------------------------------------------------- |
| Mandatory wallet at checkout             | Blocks the P0 "buy without a wallet" scenario; couples revenue to wallet adoption |
| Private settlement on Midnight           | Out of scope; would be a bridge/custody product the plan forbids                  |
| Off-chain proof verification by merchant | Not supported by the stack (spike §7); would require inventing APIs               |
| Merchant-run issuers from day 1          | Key management burden on merchants; plan defers to future work                    |

## Required confirmations

- [ ] Project owner confirms optional-wallet UX and the issuer-attested model (plan §14).
- [ ] Project owner accepts transaction-based verification and its documented metadata leakage.
- [ ] Project owner chooses the public test network (spike recommends `preview`).

## Follow-ups

- M5 implements issuer authorisation, commitments, claim, prove, revoke and local + public test
  deployment, with the contract tests listed in plan §7.
- ADR-0008 pins the toolchain this depends on.
