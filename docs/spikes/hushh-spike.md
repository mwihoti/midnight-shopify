# Hushh spike: the `hushh` payment adapter end to end on a localnet with real proofs

Date: 2026-12-11. Scope: prove that the server-side `hushh` `PaymentAdapter`
(`packages/payments-hushh`, ADR-0009) settles a real deposit made with real zero-knowledge proofs
through a real Midnight node, indexer and proof server, and that the merchant can claim the funds
with their own passport key. Companion research (what Hushh is, licence, toolchain, roadmap):
`docs/spikes/hushh-research.md`. Code: `packages/payments-hushh/e2e/{run,wallet,contracts,log}.ts`,
`e2e/localnet.mjs`, `compose.localnet.yml`.

Legend: **DONE/VERIFIED** = executed on this machine on 2026-12-11; the output is pasted below
unedited (only the node's `RPC-CORE` noise lines were stripped from stdout before the log was saved).
**NOT DONE** = stated reason.

> TESTNET · NIGHT has no monetary value. The chain in this spike is a throwaway local dev chain; the
> funding seed is the public `midnight-node` dev-preset genesis seed. Nothing here can target mainnet.

## 1. Exact versions used

| Component                                     | Version                                    | How verified                                                                                                                              |
| --------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Compact toolchain (`compact compile +0.36.1`) | **0.36.1**                                 | `scripts/compile.mjs` records `--version --verbose` in `src/managed/TOOLCHAIN.txt`; installed side by side with `--no-set-default`        |
| Compact language                              | **0.28.0**                                 | `pragma language_version >= 0.28.0;` in both vendored contracts; `test/toolchain.test.ts`                                                 |
| `@midnight-ntwrk/compact-runtime`             | **0.21.0** (exact)                         | generated `contract/index.js` calls `checkRuntimeVersion('0.21.0')`; asserted by `test/toolchain.test.ts`                                 |
| `@midnightntwrk/midnight-js-*`                | **5.0.2**                                  | package pins (contracts, indexer-public-data-provider, http-client-proof-provider, node-zk-config-provider, level-private-state-provider) |
| `@midnight-ntwrk/compact-js`                  | 3.0.2                                      | package pin (what Midnight.js 5.0.2 and the vendored SDK target; npm marks it deprecated in favour of the new scope)                      |
| `@midnightntwrk/ledger-v9`                    | **1.0.2**                                  | package pin (same version as the rest of the repository)                                                                                  |
| Wallet SDK (Node buyer / merchant wallet)     | facade 5.0.1, dust 5.1.0, hd 4.0.0, …      | `e2e/wallet.ts` (ported from upstream `midnight/src/node/wallet.ts`)                                                                      |
| `midnightntwrk/midnight-node`                 | **2.1.101** (`CFG_PRESET=dev`)             | `compose.localnet.yml`; probe `chain_getHeader` answered block 67 at start                                                                |
| `midnightntwrk/indexer-standalone`            | **4.4.101**                                | `compose.localnet.yml`; GraphQL at `http://127.0.0.1:8088/api/v4/graphql`                                                                 |
| `midnightntwrk/proof-server`                  | **9.0.2**                                  | `GET /version` = `9.0.2` (log line `proof server version 9.0.2`)                                                                          |
| Node.js                                       | **26.7.0**                                 | `process.version` printed in the log; package `engines` says `>= 22.12`                                                                   |
| Rest of VeilCommerce (for contrast, not used) | Compact 0.37.0 / runtime 0.22.0 / M.js 6.0 | `packages/midnight`, `contracts/purchase-entitlement` (ADR-0008); untouched by this spike                                                 |

The Hushh tuple above is the Ledger 9.1 set the Hushh preprod contracts were compiled with. It lives
only in `packages/payments-hushh` (ADR-0009 §"toolchain isolation"); the default `compact` toolchain
on the machine remains 0.37.0.

## 2. What ran

```sh
# one-time: the side-by-side toolchain (scripts/compile.mjs does this itself when 0.36.1 is missing)
compact update --no-set-default 0.36.1
pnpm --filter @veilcommerce/payments-hushh compile:zk      # prover/verifier keys (registry link_* keys ~4 MB each)

pnpm --filter @veilcommerce/payments-hushh e2e:env:up      # node + proof server, wait for block >= 2, then indexer
pnpm --filter @veilcommerce/payments-hushh e2e:local       # tsx e2e/run.ts  -> the log in section 3
pnpm --filter @veilcommerce/payments-hushh e2e:env:down    # docker compose down -v (chain, indexer, key cache gone)
```

`e2e/run.ts` does, in order (every `check` exits non-zero on failure):

1. Probes the three services; compiles with keys if the prover keys are missing.
2. Starts the genesis-funded dev wallet (`WalletFacade` with shielded + unshielded + dust wallets) and
   waits for sync. This one wallet plays the **buyer** (deposits NIGHT) and receives the **merchant's
   claims**; the merchant's _passport_ keys are separate (`deriveKeys(randomBytes32())`, never seen by
   the adapter).
3. Deploys `night_registry` (random attester key, never used: social links are out of scope) and
   `hushh_vault` with real proofs; writes the addresses to the gitignored `e2e/deployments/local.json`.
4. Merchant registers `store-<run>.night` (`register_name`, real proof).
5. Builds the adapter with `createIndexerStateReader` against the **real indexer** and an in-memory
   account resolver (`recipient: store-<run>`, `nightPerCurrencyUnit: '1'`, display name `E2E Store`).
6. `createInvoice` for a USD 5.00 order: expects a 5 NIGHT quote (`5_000_000` base units), the
   merchant's display name in `payTo`, the registry `tipPk` in the pay instructions, and `pending`
   before any deposit.
7. Buyer: `parsePayInstructions` → `assertNetworkAllowed` → `buildDepositCall` (the same code the
   checkout island will run) → `callTx.deposit(commitment, amount, ct)` with a real proof, while
   `watchInvoice` is already polling (1 s initial, 5 s cap, 5 min deadline).
8. Asserts the watcher ended with `settled`, `final: true`, `settlementRefs = [commitmentHex]`,
   `received = 5_000_000`.
9. Negative: a second invoice is paid with **half** the amount (ciphertext sealed for the half too) →
   `exception` / `partial` with `received` = half.
10. Merchant scans the vault inbox with the passport box key: both tips found (amount taken from the
    ledger, not the ciphertext); claims the 5 NIGHT tip with a real proof; wallet NIGHT rises by exactly
    `5_000_000` (fees are paid in DUST); adapter still `settled` and now sees `claimed`.
11. Second claim of the same tip is rejected by the circuit.
12. Recovery: the partial tip is claimed from `providerData.rhoHex` + the merchant `tipKey` **without**
    an inbox scan; balance rises by the half amount; the partial invoice stays an `exception`.

## 3. Evidence log (DONE/VERIFIED, verbatim)

`packages/payments-hushh/e2e/evidence/localnet-run-2026-12-11.log`:

```text
$ tsx e2e/run.ts
[+   0.0s] hushh localnet e2e run=ifozl1 TESTNET · NIGHT has no monetary value
[+   0.0s] versions: compact 0.36.1 (language 0.28.0) / compact-runtime 0.21.0 / midnight-js 5.0.2 / ledger-v9 1.0.2 / node.js v26.7.0
[+   0.0s] images: midnightntwrk/midnight-node:2.1.101, midnightntwrk/indexer-standalone:4.4.101, midnightntwrk/proof-server:9.0.2
[+   0.0s] probe localnet services ...
[+   0.1s] probe localnet services ok (0.1s)
[+   0.1s]   proof server version 9.0.2; node at block 67
[+   0.1s]   prover keys present
[+   0.1s] start + sync genesis dev wallet ...
[+  30.6s] start + sync genesis dev wallet ok (30.5s)
[+  30.6s]   wallet mn_addr_undeployed1h3ssm5ru2t6eqy4g3she78zlxn96e36ms6pq996aduvmateh9p9sk96u7s
[+  30.6s]   NIGHT balance 250000000000000 base units
[+  30.6s]   check ok: genesis wallet holds enough NIGHT for two deposits
[+  30.6s] deploy night_registry (real proof) ...
[+  51.0s] deploy night_registry (real proof) ok (20.4s)
[+  51.0s]   registry f35fd9186fea9f7720c5034c942bf87aa2f7584c6c5541e090a7943859d9f061
[+  51.0s] deploy hushh_vault (real proof) ...
[+  68.1s] deploy hushh_vault (real proof) ok (17.1s)
[+  68.1s]   vault    8c39429ec5a5349e6202d933c198ad95cb3294d385c56e12a2314a04240a3cdd
[+  68.1s]   wrote /home/gene/Work/midnight-shopify-store/packages/payments-hushh/e2e/deployments/local.json
[+  68.1s] merchant registers store-ifozl1.night (real proof) ...
[+  91.8s] merchant registers store-ifozl1.night (real proof) ok (23.6s)
[+  91.8s]   tx 006c5881d30cc2ead7b9d46862d7880bbb0109efb6be752b642af11602bad0d2a9
[+  91.8s] adapter.createInvoice($5.00 -> 5 NIGHT) ...
[+  91.8s] adapter.createInvoice($5.00 -> 5 NIGHT) ok (0.0s)
[+  91.8s]   check ok: quote is 5_000_000 base units
[+  91.8s]   check ok: payTo shows the merchant display name
[+  91.8s]   handle hushh1:29b1292da60ec50a0eae8c92584e89611299fd3122d4630ff60098c48fd373af:5000000:1796962070
[+  91.8s]   commitment 29b1292da60ec50a0eae8c92584e89611299fd3122d4630ff60098c48fd373af
[+  91.8s]   check ok: instructions carry the merchant tipPk from the registry
[+  91.8s]   check ok: invoice is pending before any deposit
[+  91.9s]   check ok: deposit call amount equals the quote
[+  91.9s] buyer deposits 5 NIGHT under the server commitment (real proof) ...
[+ 110.4s] buyer deposits 5 NIGHT under the server commitment (real proof) ok (18.6s)
[+ 110.4s]   tx 00b0c65d37ce445fbe67e33d60bcf897508aec6afa3f62fd057119eb11dd6be00b
[+ 110.4s] watchInvoice until settled ...
[+ 113.9s] watchInvoice until settled ok (3.5s)
[+ 113.9s]   check ok: watcher ended by a terminal state, not the deadline
[+ 113.9s]   check ok: state is settled (got settled)
[+ 113.9s]   check ok: settled is final
[+ 113.9s]   check ok: settlementRefs = [commitmentHex]
[+ 113.9s]   check ok: received 5_000_000 base units
[+ 113.9s]   polls 7; deposit call 18.6s; settled observed 22.1s after submission started (3.5s after the call returned)
[+ 113.9s] adapter.createInvoice (second order) ...
[+ 113.9s] adapter.createInvoice (second order) ok (0.0s)
[+ 113.9s] buyer deposits only HALF (2.5 NIGHT) under the second commitment ...
[+ 134.5s] buyer deposits only HALF (2.5 NIGHT) under the second commitment ok (20.5s)
[+ 134.5s]   tx 00fd0c9c554de13fdc37fdb840deddfa5cfd94183f073f2eeae7de427e0736b9de
[+ 134.5s]   check ok: half payment -> exception (got exception)
[+ 134.5s]   check ok: classification reason is partial
[+ 134.5s]   check ok: received shows the half amount
[+ 134.5s] merchant scans the vault inbox ...
[+ 134.5s] merchant scans the vault inbox ok (0.0s)
[+ 134.5s]   check ok: inbox scan finds the first tip
[+ 134.5s]   check ok: first tip: 5 NIGHT, unclaimed
[+ 134.5s]   check ok: inbox scan also finds the half tip (amount from the ledger, not the ciphertext)
[+ 134.5s] merchant claims the 5 NIGHT tip to the wallet (real proof) ...
[+ 151.8s] merchant claims the 5 NIGHT tip to the wallet (real proof) ok (17.3s)
[+ 151.8s]   tx 00fa2dc7e0e2dd34df0d05a51292e4106d8e780e02266896ec0c4aa46b79ef384d
[+ 151.8s] wait for the wallet NIGHT balance to change ...
[+ 151.8s] wait for the wallet NIGHT balance to change ok (0.0s)
[+ 151.8s]   check ok: NIGHT rose by exactly 5_000_000 (249999992500000 -> 249999997500000; fees are DUST)
[+ 151.8s]   check ok: adapter still reports settled after the claim
[+ 151.8s]   check ok: adapter sees the tip as claimed
[+ 151.9s]   second claim rejected: failed assert: tip already claimed
[+ 151.9s]   check ok: second claim of the same tip is rejected
[+ 151.9s]   check ok: providerData carries rhoHex
[+ 151.9s] recovery: claim the partial tip with rho + tipKey only (no inbox scan) ...
[+ 170.5s] recovery: claim the partial tip with rho + tipKey only (no inbox scan) ok (18.6s)
[+ 170.5s]   tx 00cfb3b06c6d6a0dac6590725ebb01d2d67292cca6032c2030f28403d4c29ecdc3
[+ 170.5s]   check ok: NIGHT rose by the partial amount (249999997500000 -> 250000000000000)
[+ 170.5s]   check ok: partial tip is now claimed on-chain
[+ 170.5s]   check ok: partial invoice stays an exception for the merchant
[+ 170.5s] vault tips=2 balance=0; final wallet NIGHT 250000000000000
[+ 170.5s] commitments: 29b1292da60ec50a0eae8c92584e89611299fd3122d4630ff60098c48fd373af (settled+claimed), 345526d4d16d0feaa37965a7f08367eb56f23beb47be748946b0c2c69c419308 (partial+claimed)
[+ 170.5s] ALL CHECKS PASSED
exit=0
```

Result: **exit 0, 25/25 checks, 170.5 s wall clock**, seven real-proof transactions (two deploys,
`register_name`, two `deposit`s, two `claim`s including the recovery claim). The wallet ended
exactly where it started (`250000000000000` base units): the buyer's two deposits came back through
the merchant's two claims into the same wallet, and fees were paid in DUST.

Run history, for honesty: this is **run 3**. Run 1 failed at `register_name` with a
`ContractRuntimeError` raised in the e2e harness; `e2e/run.ts` was fixed before run 3 (the contracts,
the vendored SDK and the adapter were not changed for it). Run 2 was killed with SIGTERM by the
orchestration harness before finishing (not a test failure). No check was weakened between runs.

## 4. Per-step timings

| Step                                                   | Duration | Notes                                                                                    |
| ------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------- |
| Probe node / indexer / proof server                    | 0.1 s    | node already at block 67 from `e2e:env:up`                                               |
| Genesis dev wallet start + sync                        | 30.5 s   | first sync of a fresh wallet against the indexer; `250_000_000_000_000` base units NIGHT |
| Deploy `night_registry` (real proof)                   | 20.4 s   | address `f35fd918…9f061`                                                                 |
| Deploy `hushh_vault` (real proof)                      | 17.1 s   | address `8c39429e…a3cdd`                                                                 |
| Merchant `register_name` (real proof)                  | 23.6 s   | `store-ifozl1.night`                                                                     |
| `adapter.createInvoice` (indexer read of the registry) | 0.0 s    | rounds to 0.0 s at this resolution; includes the live registry lookup                    |
| Buyer `deposit` 5 NIGHT (real proof)                   | 18.6 s   | proof + balance + submit, measured until the call returned                               |
| `watchInvoice` → `settled`                             | 3.5 s    | after the deposit call returned; 7 polls total; 22.1 s after submission started          |
| Buyer `deposit` 2.5 NIGHT (real proof)                 | 20.5 s   | partial payment                                                                          |
| Merchant inbox scan                                    | 0.0 s    | two inbox entries, trial decryption in-process                                           |
| Merchant `claim` 5 NIGHT (real proof)                  | 17.3 s   | balance already updated when polled                                                      |
| Recovery `claim` with rho + tipKey only (real proof)   | 18.6 s   | no inbox scan                                                                            |
| **Total**                                              | 170.5 s  |                                                                                          |

Proof times (17–24 s per transaction) are the proof server on this developer machine with roughly
3–4 GB of free RAM. Upstream states the vault's prover keys total about 0.9 MB and the registry's
largest keys (`link_social` / `link_email`, Jubjub Schnorr) about 4.2 MB each; those `link_*` keys
were compiled but never used in this run. Key sizes were not re-measured here.

## 5. What was NOT run and why

| Item                                                         | Status       | Reason                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------ | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preprod (the network Hushh is actually deployed on)          | **NOT DONE** | Public test networks need the owner's approval (RUNBOOK §0); preprod node/indexer reads require a Blockfrost project id we do not have; a wallet holding preprod tNIGHT **and** DUST would be needed; nothing was to be created or paid for in this phase. The procedure is in section 7                        |
| Browser wallet flow (Lace / 1AM via DApp Connector)          | **NOT DONE** | The buyer in this run is a Node `WalletFacade` wallet. The checkout island (`@veilcommerce/payments-hushh/client` + Vite bundle) was not exercised in a browser; `buildDepositCall` is the same code, but wallet discovery, `connect(networkId)`, `balanceUnsealedTransaction`/`submitTransaction` are untested |
| Midnight finality guarantee behind `HUSHH_SETTLEMENT_POLICY` | **NOT DONE** | The adapter treats "tip present in indexed state" as final. This was not checked against the Midnight finality documentation; see finding 2 below                                                                                                                                                               |
| Upstream `undeployed` addresses                              | n/a          | Deliberately not used: they are only valid for Hushh's own localnet deploy. Our deploy produced new addresses (log) and the adapter was given them explicitly (`network: { networkId: 'undeployed', vault, registry }`)                                                                                         |
| Social / email links (`link_social`, `link_email`)           | n/a          | Out of scope: a merchant passport only needs `register_name`. The registry was deployed with a throwaway attester key that was never used                                                                                                                                                                       |
| Claim links / scratch cards (`payLink`, `claimLink`)         | n/a          | Not part of the merchant design (ADR-0009 rejects the pay-link custody model)                                                                                                                                                                                                                                   |

## 6. Findings for M3 (checkout wiring)

1. **Settlement latency is small.** The watcher observed `settled` 3.5 s after the deposit call
   returned (22.1 s after submission started, most of which is proving). A 2 s initial / 30 s capped
   poll (the adapter's defaults) is fine; the worker should keep polling until `expiresAt`.
2. **Finality is an assumption, not a verified fact.** `classify.ts` documents
   `HUSHH_SETTLEMENT_POLICY`: present in indexed state = final. Before any public-network use, read the
   Midnight finality documentation for node 2.1.x and decide whether the worker needs a
   confirmation delay (the upstream roadmap's own watcher "waits N blocks for finality"). Until then,
   M3 should surface `final` as the adapter reports it but keep automatic fulfilment behind the
   normal order transition guard (`settled` never regresses).
3. **Buyers need DUST, not just NIGHT.** Every Midnight transaction pays fees in DUST, which a wallet
   generates from held NIGHT over time. The checkout copy must say so (the log shows NIGHT moving in
   exact amounts because fees never touch it). A buyer with tNIGHT and no DUST cannot pay.
4. **Preprod server reads need a Blockfrost project id.** The adapter reads vault and registry state
   through the indexer. On preprod the indexer URL carries `?project_id=…`; keep it in
   `HUSHH_INDEXER_URL` (server-only, redacted). A browser buyer never needs our key: the wallet reports
   its own indexer URIs through the DApp connector.
5. **Partial payment burns the invoice but the funds stay claimable.** The commitment is a one-shot
   key in `tips`: once the half deposit landed under it, no second deposit can complete the invoice.
   The adapter reports `exception` / `partial` with the received amount; the merchant can still claim
   the half (verified) and the buyer needs a **new** payment attempt for the remainder. M3 must create a
   fresh invoice (new rho) rather than ask the buyer to "top up".
6. **Recovery via rho works.** Claiming with only `providerData.rhoHex` + the merchant's `tipKey`
   succeeded without an inbox scan, so a malformed buyer ciphertext cannot strand funds as long as the
   dashboard shows `rhoHex` and `commitmentHex` to the merchant (M3 dashboard requirement). This is
   also why `provider_data` must be persisted with the attempt and never logged or returned publicly.
7. **Inbox amounts come from the ledger.** The inbox scan reported the half tip's real amount from
   `tips[commitment].amount`, not from the sealed note. The adapter never trusts the ciphertext either.
8. **Claim is one transaction per tip** (about 17–19 s of proving here). A merchant with many small
   orders will want the upstream vault v2 `claim_batch`; until then the dashboard should batch nothing
   and simply list claimable tips.
9. **Idempotency is the caller's.** Two `createInvoice` calls produce two commitments; the
   `(store_id, idempotency_key)` unique constraint in M3 is what prevents double invoices.
10. **RAM.** Node + indexer + proof server + the Node wallet ran within the 3–4 GB that were free, one
    heavy process at a time; the localnet was torn down with `-v` immediately afterwards.

## 7. Recommended preprod manual test procedure (owner-approved, not yet run)

Preconditions: owner approval for a public test network (RUNBOOK §0), a Blockfrost project id
(server-side only), a Lace or 1AM wallet on **preprod** holding tNIGHT and enough DUST for three
transactions, and the Hushh app (https://hushh.accuracy.wtf) reachable. No money is involved: preprod
NIGHT has no monetary value.

1. **Merchant passport.** In the Hushh app on preprod, claim a `.night` name for the test store (a
   passkey or passphrase passport). Note the name. Do **not** rotate its keys (`update_keys`) during
   the test.
2. **Server configuration.** `HUSHH_NETWORK=preprod`, `HUSHH_INDEXER_URL=https://<preprod
indexer>/api/v4/graphql?project_id=<id>` (and the `wss://` WS URL), leave
   `HUSHH_VAULT_ADDRESS` / `HUSHH_REGISTRY_ADDRESS` empty to use the vendored preprod addresses
   (`c6c3efd0…9980` / `e9a499d3…1563`), `NEXT_PUBLIC_HUSHH_NETWORK=preprod`. Confirm the app refuses
   `preview` and anything containing `mainnet`.
3. **Resolution check (read-only).** Create an invoice for the test store with
   `recipient = <name>` and `nightPerCurrencyUnit = '1'`; confirm `payInstructions.merchantTipPk`
   matches the passport's `tip_pk` shown in the Hushh app and that `getInvoice` returns `pending`.
4. **Exact payment.** Open the checkout (or the developer preview route `/dev/hushh-pay` on a local
   build pointed at preprod), connect the wallet, confirm the island refuses to proceed if the wallet
   is on another network, submit the deposit, record the tx id, and watch the status reach `settled`
   (expect well under a minute after the wallet reports submission).
5. **Claim.** In the Hushh app's inbox, confirm the tip appears with the exact amount and claim it;
   confirm the wallet balance rises by exactly the amount and the adapter still reports `settled` with
   `claimed: true` (`inspectInvoice`).
6. **Partial payment.** Create a second invoice and deposit less than the quote under its
   commitment. Neither the island (it only builds the exact deposit) nor the Hushh app (it generates
   its own rho) can do this, so it needs the e2e harness pointed at preprod (a `HUSHH_E2E_*` network
   entry and a funded seed, not written yet) or a deliberately modified island build. If neither is
   available, skip this step and rely on the localnet evidence above. Expected: `exception` /
   `partial`; the partial is claimable from the inbox; the invoice stays an exception.
7. **Expiry.** Create a third invoice with a 60 s TTL and do not pay; expect `expired` after the TTL.
8. **Recovery.** Take `rhoHex` from the second invoice's `provider_data` and claim with the
   passport key outside the inbox flow (the SDK call `hushh.claim({ rho }, keys.tipKey, address)`);
   this is the dashboard "recover" action M3 must expose.
9. Record for each transaction: tx id, block, wall-clock time to `settled`, the indexer's reported
   state, and whether finality needed a delay. Append the evidence to this document under a new
   "Preprod run" section and update finding 2.
