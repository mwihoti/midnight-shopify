# ADR-0009: "Pay with Hushh" — an additional NIGHT-on-Midnight-testnet payment adapter

- Status: **Accepted** (user-directed addition, 2026-12-11: the owner explicitly asked to "implement
  Hushh protocol" in the store; recorded here so it is not mistaken for scope creep)
- Date: 2026-12-11
- Deciders: project owner (human); design and implementation by the Hushh integration agents
- Related: plan §2, §6 (payments, exception flow), §7 (Midnight), §13 (honest labels, no mainnet);
  ADR-0003 (merchant-direct settlement, no custody), ADR-0005 (Midnight is not private settlement),
  ADR-0007 (USDC provider selection — **not replaced** by this ADR), ADR-0008 (toolchain pinning);
  `docs/spikes/hushh-research.md`, `docs/spikes/hushh-spike.md`, `packages/payments-hushh/README.md`

## Context

Hushh Protocol ("social payments on Midnight", by Nikku.Dev / MidSkills) lets anyone pay NIGHT to a
`.night` name; the recipient claims with a zero-knowledge proof. It is a prototype deployed on Midnight
**preprod** (2026-11-24), unaudited, with the upstream warning "do not use with real value". The
owner asked for it to be implemented in the store. Constraints that still apply from the plan: no
custody or pooling (§6, ADR-0003), honest labels and no invented APIs (§13), never mainnet (§7, §11),
M1–M5 features are built in their own milestones (no checkout page, auth or product CRUD here).

Facts established by the research (`hushh-research.md`):

1. The vault commitment is `note_commitment(owner_key(sk), rho)`; the **amount is not bound** into it,
   `deposit` needs no secret, and only the passport holder (`sk`) can `claim`. `rho` alone cannot
   claim.
2. Hushh has **no webhooks**; the chain has no invoice object and no deposit timestamp.
3. The only npm release is `UNLICENSED`; the repository source is MIT.
4. The Hushh contracts were built with the Ledger 9.1 tuple (Compact 0.36.1 / compact-runtime 0.21.0
   / Midnight.js 5.0.2), incompatible at load time with the repository's 0.37.0 / 0.22.0 / 6.0.0.
5. Preprod server reads need a Blockfrost project id; `preview` has no Hushh deployment.

## Decision

Add a payment provider `hushh` ("Pay with Hushh — NIGHT on Midnight testnet") implemented in a new
workspace package `@veilcommerce/payments-hushh`, with the following design.

1. **Non-custodial.** The merchant owns a Hushh passport (a `.night` name registered in the
   `night_registry`) and claims funds with their own passport key. The platform never holds NIGHT,
   merchant keys or claim secrets. The merchant's recipient (`name` / `@handle` / email) and the
   merchant-configured rate "NIGHT per 1.00 of currency" live on the payment account
   (`payment_accounts.settlement_config`).
2. **The server picks `rho`.** `createInvoice` resolves the merchant recipient through the registry
   at invoice time (fresh `tipPk` / `boxPk`), draws `rho` as 31 random bytes interpreted as a field
   element (upstream's `randomRho` construction), computes `commitment = note_commitment(merchantTipPk,
rho)` with our own compiled vault, and quotes the NIGHT amount from the order price with exact
   bigint arithmetic (decimal-string rate, rounded **up** to the base unit, refused above `Uint<64>`).
   `providerInvoiceId` is the self-describing handle
   `hushh1:<commitmentHex>:<amountBaseUnits>:<expiresAtUnixSeconds>`, so `getInvoice` is stateless.
   `Invoice.payTo = { address: merchant display name, asset 'NIGHT', network 'midnight-<networkId>',
amountBaseUnits }`. The invoice carries buyer-facing `payInstructions` (network, vault, commitment,
   `rho`, amount, merchant keys, expiry, testnet label) and `providerData` (the same plus the
   recipient), which the caller persists on `payment_attempts.provider_data`. The buyer legitimately
   learns `rho` — in plain Hushh the sender generates it — and `rho` cannot claim.
3. **`getInvoice` classifies indexed vault state.** Tip absent and before expiry → `pending`; absent
   and expired → `expired`; present with the exact amount → `settled` (`final: true`,
   `settlementRefs: [commitmentHex]`); present with less → `exception` (`partial`: the commitment is
   spent, a new attempt is needed, the merchant can still claim); more → `exception` (`excess`);
   exact but first observed after expiry → `exception` (`late`), per plan §6. A tip present in indexed
   state counts as final (`HUSHH_SETTLEMENT_POLICY`, an assumption to confirm against the Midnight
   finality documentation before public-network use). Lateness is judged at **first observation**
   because the chain state carries no deposit timestamp: the caller persists the `fetchedAt` of the
   first poll that saw the tip and passes it back as `firstObservedAt` on later reads, so a
   settled-on-time invoice never reads as `late` afterwards; without the hint the read uses `now` and
   the caller's transition guard (`settled` never regresses) is the backstop. An absent tip at or
   after expiry is `expired` but **not final** for a late-deposit grace (`lateGraceMs`, default
   120 s) so a deposit still proving at expiry is observed as `exception/late`; after the grace
   `expired` is final and only a reconciliation pass (M3/M4) would see a later deposit.
4. **No webhooks.** `verifyWebhook` rejects every call with the new error code
   `PAYMENT_WEBHOOKS_UNSUPPORTED` (405, `@veilcommerce/shared`). Settlement is discovered by polling
   `getInvoice` with a pure, injectable `InvoiceWatcher` (exponential backoff, stops at final
   statuses, a final look `finalLookMs` = 1 s before `expiresAt` so the backoff never straddles
   expiry, and continued polling through the late-deposit grace with the last poll at
   `expiresAt + lateGraceMs`); the worker wires it in M3/M4. A buyer's "I paid, tx X" hint may trigger an immediate poll
   and nothing else.
   - **Simulations are labelled mechanically.** The in-process `SimulatedHushhChain` marks its reader
     (`simulation: true`, `simulationLabel`); `createHushhAdapter` refuses a marked source unless
     `allowSimulation: true` is passed under `APP_ENV=local`, and then reports `isSimulation: true`
     with the label, so a mis-wired deployment is refused or labelled rather than reporting fake
     ledger state as real (plan §13).
5. **Buyer side (browser island).** Builds the deposit exactly like upstream `sendTip` but with the
   server's `rho`: re-verifies `commitment == note_commitment(merchantTipPk, rho)`, seals `(rho,
amount)` to the merchant's box key, and calls `deposit(commitment, amount, ct)` through a connected
   DApp-connector wallet (Lace / 1AM) on the invoice's network. Refuses to run if the wallet network
   differs from the invoice network or contains `mainnet`. Because Next 16 + Turbopack cannot bundle the
   `compact-runtime` WASM, the island is a separately built Vite bundle loaded at runtime; the Next app
   is not switched to webpack.
6. **Merchant recovery.** The dashboard (M3) shows `rhoHex` and `commitmentHex` so a merchant whose
   inbox scan misses a tip (for example a malformed buyer ciphertext) can claim with
   `claim({ rho }, keys.tipKey, address)`. Documented rule: do not rotate passport keys
   (`update_keys`) while invoices are open.
7. **Labels and networks.** "TESTNET · NIGHT has no monetary value" and the honest privacy statement
   (tips are unshielded: sender, amount and receiving wallet are public; a claim reveals the deposit it
   spent; names and keys are public; what is private is that the recipient's identity is not in the
   tip. Upstream's "no server learns who got paid" is dropped: because the server picks `rho` for a
   known merchant, it knows which merchant each invoice pays) appear wherever the provider is visible.
   `HUSHH_NETWORK ∈ { undeployed, preprod }`; `preview` is refused (no Hushh deployment) and anything
   containing `mainnet` is refused unconditionally, including by a database CHECK on
   `payment_attempts`.
8. **Vendoring and toolchain isolation.** The MIT SDK source is vendored at commit `451c67c` with
   `LICENSE` + `NOTICE.md`; the Compact contracts are recompiled from the verbatim sources with the
   side-by-side toolchain 0.36.1 (`compact update --no-set-default 0.36.1`, default stays 0.37.0);
   the package pins its own Ledger 9.1 dependency tuple. `packages/midnight` and
   `contracts/purchase-entitlement` are not changed. A compatibility test asserts our pure circuits
   reproduce upstream's vectors.

## Consequences

Positive:

- A second, genuinely non-custodial testnet rail that uses Midnight itself, exercising the
  `PaymentAdapter` contract (`createInvoice` / `verifyWebhook` / `getInvoice`) with a chain-watched
  provider; the normalised exception flow of plan §6 fits without changes.
- Proven end to end on a localnet with real proofs (`hushh-spike.md`: settled 3.5 s after the deposit
  call returned; partial → exception; merchant claim and rho-only recovery).
- Nothing about the USDC path changes: Hushh is **additional**. ADR-0007 still decides the M3 USDC
  sandbox adapter, and the plan's acceptance gate for M3 is still measured against that adapter.

Negative / risks:

- Amount is not bound into the commitment, so a wrong amount burns the invoice (new attempt needed).
- No webhooks: settlement latency and load are those of polling the indexer; the worker must poll until
  expiry.
- Finality is an assumption until confirmed; a confirmation delay may be needed in the worker.
- A second Compact toolchain and a second Midnight.js major in the workspace (more install size, a
  second CI toolchain download, a rule that the two runtimes never meet in one bundle).
- Vendored third-party code must be re-synced by hand and re-licensed to the npm package later.
- Preprod server reads need a Blockfrost project id (a paid-tier risk if usage grows; owner approval
  per RUNBOOK §0).
- Prototype dependency: upstream may redeploy (vault v2) and change addresses or note formats.
- The browser island and the preprod flow are **not yet verified** (localnet only).

Neutral:

- Buyers need a Midnight wallet for this rail, unlike the plan's "buyers never need a wallet" USDC
  path; the storefront offers it as an option, never the only option.

## Alternatives considered

| Alternative                                                 | Why not                                                                                                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Depend on `@nikku876/hushh-sdk` from npm                    | The only release is `UNLICENSED`; `hushh-kit` is not published. Vendoring the MIT source is the only clean option until an MIT release exists                                         |
| Wait for upstream's `hushh-merchant` watcher and webhooks   | Planned (Phase 3), not written; depends on a passport view-key export that does not exist. Polling indexed state works today and the watcher can be swapped in later                  |
| Pay-link custody model (platform generates the link secret) | **Rejected:** the platform would hold the claim secret, i.e. custody of merchant funds, violating ADR-0003 and plan §6                                                                |
| Buyer-chosen `rho` (plain Hushh flow) + inbox matching      | The server could not compute the commitment in advance; matching would depend on the buyer's ciphertext (which the adapter must not trust) and on upstream's unreleased note-v2 `ref` |
| Deploy our own fork of the vault binding the amount         | Would not be "Hushh" any more: merchants' passports and the Hushh app would not see the tips. Revisit if upstream vault v2 does not bind amounts                                      |
| Use `preview` instead of `preprod`                          | Hushh is not deployed on preview; deploying our own copy there is the fork alternative above                                                                                          |
| Replace the USDC decision (ADR-0007) with Hushh             | Hushh is NIGHT-only testnet money with no monetary value; the plan requires USDC merchant-direct settlement and a buyer path without a wallet                                         |

## Security notes

- The server knows `rho` and the public `tipPk`; neither can claim. Tested: rho-only claim rejected,
  another passport cannot see or claim the tip.
- `providerData` (contains `rho`) is persisted, never logged, never returned publicly; the buyer
  receives it in `payInstructions` because the buyer needs it to seal the note.
- The island verifies the commitment before sealing, so a tampered instruction cannot redirect funds
  into an unclaimable commitment.
- `HUSHH_INDEXER_URL` / `HUSHH_INDEXER_WS_URL` are server-only and redacted; provider errors are
  wrapped with a URL-redacted cause (`redactIndexerSecrets` strips configured URLs and `project_id=`).
- Public ledger state never contains `rho` or any merchant secret (asserted by a state-dump test in
  every encoding).
- Supply chain: pinned upstream commit, recompiled from source, `NOTICE.md` lists every local change,
  compat vectors tie our build to upstream's. See THREAT_MODEL T23–T31.

## Follow-ups

- **M3 wiring:** DB-backed `HushhAccountResolver` reading `payment_accounts.settlement_config`
  (recipient, `nightPerCurrencyUnit`, display name) with a dashboard form; adapter registry entry
  for `PAYMENT_PROVIDER=hushh`; a payment-attempt status endpoint the island polls; worker job running
  `InvoiceWatcher` until expiry; dashboard view of `rhoHex` / `commitmentHex` with the recovery
  instructions; persistence of `providerData` on `payment_attempts.provider_data`.
- **M3 (lateness):** persist the `fetchedAt` of the first `getInvoice` result with `received` as
  `payment_attempts.first_observed_at`; pass it as `firstObservedAt` on every later `getInvoice` /
  `inspectInvoice`; dashboards show the stored state and never re-classify live without it; the
  worker uses the watcher's default final look (or a shorter one) and the same `lateGraceMs` as the
  adapter. Owner decision pending on the grace length (120 s default, sized for localnet proof
  times) and on whether a late exact deposit may be fulfilled automatically (today: `exception`).
- **M3/M4 (reconciliation):** re-read `expired` Hushh attempts periodically (`inspectInvoice`) for
  a bounded period after the grace and raise an `exception` when a tip is found; without it a deposit
  landing after the grace is visible only in the merchant inbox (RUNBOOK §11.7).
- **M3 (simulation):** the adapter registry never passes `allowSimulation`; only tests and
  `APP_ENV=local` demos construct the adapter over `SimulatedHushhChain`.
- **M3/M4:** decide the confirmation delay once the Midnight finality guarantee is read; expose the
  decision as `HUSHH_SETTLEMENT_POLICY` in the RUNBOOK.
- **Preprod manual test** per `hushh-spike.md` §7 after owner approval and a Blockfrost project id.
- **Browser island verification** (Lace and 1AM on preprod) and the Vite build of the WASM.
- **Upstream tracking:** note v2 `ref` (would allow Hushh-hosted invoices), `hushh-merchant`
  webhooks, vault v2 (new addresses, batch claim, refunds), MIT npm release (drop the vendored copy).
- **ADR-0007 relationship:** unchanged. The owner's confirmations in ADR-0007 are still required for
  the M3 USDC adapter; this ADR adds a provider, it does not substitute one.
