# @veilcommerce/payments-hushh

Hushh Protocol integration for VeilCommerce: **"Pay with Hushh — NIGHT on Midnight testnet"**.

> **TESTNET · NIGHT has no monetary value.** Hushh is a prototype by Nikku.Dev (MidSkills), deployed on
> Midnight **preprod** on 2026-11-24, unaudited; upstream says "do not use with real value". This package
> never defaults to, and refuses, any network id containing `mainnet`. Allowed `HUSHH_NETWORK` values are
> `undeployed` (local devnet) and `preprod`. `preview` is not valid: Hushh is not deployed there.

## What this is

[Hushh](https://forum.midnight.network/t/1404) is "social payments on Midnight": a sender deposits
unshielded NIGHT into a vault contract under a commitment `H(owner_key(sk), rho)`, with a note sealed to the
recipient's X25519 key stored in an on-chain inbox; the recipient (a `.night` name, `@handle` or email
registered in the `night_registry`) claims with a zero-knowledge proof that they know `(sk, rho)`.

VeilCommerce uses it **non-custodially**: the merchant owns a Hushh passport and claims with their own key;
the platform never holds NIGHT or merchant keys.

## Entry points

| Import                                 | Runs in       | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@veilcommerce/payments-hushh`         | anywhere      | vendored Hushh SDK re-export, `HUSHH_TOOLCHAIN`, `HUSHH_NETWORKS`, `HUSHH_NETWORK_IDS`, `HUSHH_TESTNET_LABEL`                                                                                                                                                                                                                                                                                                                                                              |
| `@veilcommerce/payments-hushh/server`  | Node only     | `createHushhAdapter`, `createInMemoryHushhAccountResolver`, `HushhLedgerReader`, `createIndexerStateReader`, `redactIndexerSecrets`, `encodeInvoiceHandle` / `decodeInvoiceHandle` / `invoiceHandleSchema`, `quoteNight` / `parseDecimalRate`, `randomRho` / `expectedCommitment` / `fieldToHex` / `hexToField`, `classifyTip` / `isTerminalPaymentState`, `createInvoiceWatcher` / `watchInvoice`, `resolveHushhNetwork` / `hushhNetworkFromEnv`, pay-instruction schemas |
| `@veilcommerce/payments-hushh/client`  | browser-safe  | `parsePayInstructions`, `assertNetworkAllowed`, `buildDepositCall`, `payInstructionsSchema`, encoding helpers, `HUSHH_TESTNET_LABEL`                                                                                                                                                                                                                                                                                                                                       |
| `@veilcommerce/payments-hushh/testing` | tests / demos | `SimulatedHushhChain` (SIMULATION: real compiled circuits in-process, no chain, no proofs). Its `stateReader` is marked `simulation: true`; `createHushhAdapter` refuses it unless `allowSimulation: true` is passed under `APP_ENV=local`, and then reports `isSimulation: true` + `simulationLabel`                                                                                                                                                                      |
| `@veilcommerce/payments-hushh/island`  | browser only  | `mountHushhPay`, `discoverWallets`, island state machine + texts; built by Vite into `dist/island/hushh-pay.js`, loaded by apps/web at runtime                                                                                                                                                                                                                                                                                                                             |

The `/client` entry has no Node imports but does need the compiled vault module (and therefore the
`@midnight-ntwrk/compact-runtime` WASM) to recompute the commitment; the checkout island bundles it with
Vite as a separately built bundle (see below). Never import `/server` from browser code.

### Browser island (`src/island`, `./island` entry)

`mountHushhPay(el, { instructions, zkAssetsBase, indexer?, proofServerUrl?, onPaid?, onError?,
onStateChange? })` renders a framework-free (plain DOM) "Pay with Hushh" widget and returns an unmount
function. It validates the pay instructions, recomputes the commitment with the compiled vault's pure
circuit, lists the injected DApp Connector 4.x wallets (`window.midnight.*`, "No Midnight wallet detected —
install Lace or 1AM" when none), calls `connect(networkId)` synchronously in the click handler, refuses a
wallet on another network or anything mainnet-like (`assertNetworkAllowed`), builds midnight-js 5.0.2
providers around the wallet (`FetchZkConfigProvider` over `<zkAssetsBase>/hushh_vault`, the wallet's
`getProvingProvider` or, if the buyer picks it, an http proof server such as Lace's `http://localhost:6300`,
indexer URIs from `getConfiguration()` unless overridden, in-memory private state), then
`findDeployedContract` + `callTx.deposit(...buildDepositCall(ins))`, showing seal → prove → wallet → submit
and the transaction id. Every render carries "TESTNET · NIGHT has no monetary value" and the privacy
statement.

Build: `pnpm --filter @veilcommerce/payments-hushh build:island` (Vite 8 + `vite-plugin-wasm`, target
`esnext`, `vite.island.config.ts`) → `dist/island/hushh-pay.js` plus `chunks/` and `assets/*.wasm`
(gitignored). The wasm-pack "bundler" modules of `@midnightntwrk/ledger-v9` and
`@midnightntwrk/onchain-runtime-v4` become `WebAssembly.instantiate` calls that fetch the `.wasm` files
next to the bundle (`import.meta.url` relative). Browser download for one deposit: ~13.6 MB (≈5.6 MB
gzip), dominated by ledger-v9 (10.8 MB); the lazily loaded ledger-v8 era chunk (~12 MB on disk) is never
fetched on Hushh's Ledger 9.1 networks. `zk:export <dir>` copies `src/managed/hushh_vault/{keys,zkir,compiler}`
for `FetchZkConfigProvider` (runs `compile:zk` first when keys are missing). `apps/web` publishes both to
`public/hushh/` (`scripts/hushh-sync.mjs`, run before `next dev` / `next build`) and imports the bundle at
runtime, so Next.js / Turbopack never bundles Midnight WASM. `sample:instructions` prints a valid sample
JSON for the `/dev/hushh-pay` preview. Tests: `test/island/*` (pure state machine, wallet discovery, DOM
flow under jsdom with a mocked `window.midnight` and an injected deposit executor) and the apps/web
Playwright spec `e2e/hushh-pay.spec.ts` (real Chromium loads the bundle, the WASM commitment check runs,
"No Midnight wallet detected").

## Payment flow (adapter design)

1. **Server picks `rho`.** `createInvoice(input, idempotencyKey)` resolves the merchant's Hushh recipient
   (`.night` name / `@handle` / email from the payment account's `settlement_config`) in the
   `night_registry` at invoice time (fresh `tipPk` / `boxPk`), draws `rho` = 31 random bytes as a field
   element (same construction as upstream `randomRho`), computes
   `commitment = note_commitment(merchantTipPk, rho)` with our own compiled vault, and quotes the NIGHT
   amount from the order price with the merchant-configured rate "NIGHT per 1.00 of currency" (exact
   bigint arithmetic, rounded **up** to the base unit, refused above `Uint<64>`). The caller passes
   `expected.amountBaseUnits = 0n` to say "quote for me"; a non-zero amount must equal the quote.
   `expiresAt` is truncated to whole seconds.
2. **Stateless handle.** `providerInvoiceId` is `hushh1:<commitmentHex 64>:<amountBaseUnits>:<expiresAtUnixSeconds>`.
   The chain has no invoice object; the handle carries everything `getInvoice` needs. `rho` is **not** in
   the handle: it travels in `providerData`, which the caller persists on
   `payment_attempts.provider_data`.
3. **Buyer builds the deposit** (browser): `parsePayInstructions` → `assertNetworkAllowed(walletNetworkId,
ins.networkId)` → `buildDepositCall(ins)` seals `(rho, amount)` to the merchant's box key exactly like
   upstream `sendTip`, after re-checking that `commitmentHex == note_commitment(merchantTipPk, rho)` (a
   tampered instruction cannot send funds into an unclaimable commitment) → the island calls
   `callTx.deposit(commitment, amount, ct)` through the connected DApp-connector wallet on the same
   network. Refuses a wallet on another network and anything containing `mainnet`.
4. **Settlement is discovered by polling.** `getInvoice(accountRef, handle)` reads the vault state from
   the indexer and classifies (`classifyTip`):

   | tip     | amount vs expected | now >= expiresAt | state       | reason    | final |
   | ------- | ------------------ | ---------------- | ----------- | --------- | ----- |
   | absent  | –                  | no               | `pending`   | `pending` | no    |
   | absent  | –                  | yes              | `expired`   | `expired` | yes   |
   | present | equal              | no               | `settled`   | `settled` | yes   |
   | present | equal              | yes              | `exception` | `late`    | yes   |
   | present | less               | any              | `exception` | `partial` | yes   |
   | present | more               | any              | `exception` | `excess`  | yes   |

   `settlementRefs = [commitmentHex]` whenever a tip exists; `confirmations` is undefined (see policy
   below). `inspectInvoice` additionally returns the raw classification (`reason`, `late`, `claimed`).

5. **No webhooks.** `verifyWebhook` rejects every call with `PAYMENT_WEBHOOKS_UNSUPPORTED` (HTTP 405).
   `createInvoiceWatcher` / `watchInvoice` poll `getInvoice` with exponential backoff until a terminal
   state (injectable `sleep` / `now`; retries `UPSTREAM_UNAVAILABLE`; `poke()` for a buyer's "I paid, tx
   X" hint, which only triggers an immediate poll and never sets state). The worker wires it in M3/M4.
6. **Idempotency.** `rho` is random, so two calls with the same `idempotencyKey` produce two commitments.
   The caller's unique `(store_id, idempotency_key)` constraint is the dedupe, as for every adapter; the
   key is validated (non-empty) but there is no provider to forward it to.
7. **Merchant recovery.** The dashboard (M3) shows `rhoHex` and `commitmentHex` from `providerData` so a
   merchant whose inbox scan misses a tip (e.g. the buyer sent a malformed ciphertext) can still claim with
   `hushh.claim({ rho }, keys.tipKey, address)`. **Do not rotate passport keys (`update_keys`) while
   invoices are open**: commitments are bound to the `tipPk` current at invoice time.

### Pay instructions (JSON shape, all values strings)

```json
{
  "version": "hushh-pay-v1",
  "networkId": "undeployed | preprod",
  "vaultAddress": "<64 hex>",
  "registryAddress": "<64 hex>",
  "commitmentHex": "<64 hex, most-significant byte first>",
  "rhoHex": "<64 hex, most-significant byte first>",
  "amountBaseUnits": "<integer, 1 .. 18446744073709551615>",
  "asset": "NIGHT",
  "decimals": "6",
  "merchantTipPk": "<64 hex field element>",
  "merchantBoxPkHex": "<64 hex, 32-byte X25519 public key>",
  "merchantName": "<display name, defaults to <name>.night>",
  "expiresAt": "<ISO 8601>",
  "label": "TESTNET · NIGHT has no monetary value"
}
```

`providerData` (persist, never log, never return publicly): `rhoHex`, `commitmentHex`, `amountBaseUnits`,
`merchantTipPk`, `merchantBoxPkHex`, `merchantRecipient`, `merchantName`, `registryAddress`,
`vaultAddress`, `networkId`, `expiresAt`.

### Settlement and timing policy (assumptions to confirm)

- `HUSHH_SETTLEMENT_POLICY`: a tip present in the indexed vault state counts as final. The exact finality
  guarantee of the indexer's latest state has **not** been checked against the Midnight docs yet; a
  conservative operator can add a confirmation delay in the worker.
- Lateness is judged at observation time: the chain carries no deposit timestamp, so a tip first seen at
  or after `expiresAt` is `late` even if it landed just before. The worker polls up to expiry and records
  `settled` as soon as it sees the tip; a settled payment never regresses (`PAYMENT_TRANSITIONS.settled`
  is empty), so a later reconciliation returning `late` is ignored by the caller's transition guard.

## Trust model

- The merchant's passport secrets never leave the merchant; the server knows `rho` and the public
  `merchantTipPk`, which cannot claim (the `claim` circuit needs `sk` with `owner_key(sk) == tipPk`).
  Tested: the buyer / server knowing `rho` cannot claim; another passport cannot see or claim the tip.
- The buyer learns `rho` (in plain Hushh the sender generates it). The checkout island verifies the
  commitment before sealing so a tampered instruction cannot redirect funds.
- The indexer URL may carry a Blockfrost project id on preprod (`HUSHH_INDEXER_URL`, server-only).
  `HushhLedgerReader` / `createIndexerStateReader` never log it; provider errors are wrapped in
  `AppError(UPSTREAM_UNAVAILABLE)` with a fixed message and a URL-redacted cause.
- Amounts are bigint base units end to end; no floats.

## Honest privacy statement (repeat it in every UI built on this)

- **Private:** the recipient's identity is not in the tip; passport secrets never leave the owner's
  device (only key hashes are on chain). Upstream's "no server learns who got paid" does not hold here:
  the store server chooses the commitment for a known merchant, so it knows which merchant each invoice
  pays (it never holds the merchant key).
- **Public:** tips are unshielded NIGHT, so the sender wallet, the amount and the receiving wallet are
  public; a claim reveals which deposit it spent; names, payment keys and linked handles are public; claim
  links are bearer secrets.

## Configuration (`@veilcommerce/config`)

`HUSHH_NETWORK` (`undeployed` | `preprod`), `HUSHH_INDEXER_URL`, `HUSHH_INDEXER_WS_URL` (server-only),
`HUSHH_VAULT_ADDRESS` / `HUSHH_REGISTRY_ADDRESS` (optional overrides; required for our own localnet
deploy since upstream's `undeployed` addresses are only valid for their deploy), `HUSHH_INVOICE_TTL_SECONDS`;
public `NEXT_PUBLIC_HUSHH_NETWORK`, `NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE`. Wiring:

```ts
import {
  createHushhAdapter,
  createIndexerStateReader,
  hushhNetworkFromEnv,
} from '@veilcommerce/payments-hushh/server';

const reader = createIndexerStateReader({
  queryURL: env.HUSHH_INDEXER_URL,
  subscriptionURL: env.HUSHH_INDEXER_WS_URL,
});
const adapter = createHushhAdapter({
  network: hushhNetworkFromEnv(env),
  reader,
  accounts /* M3: DB-backed */,
});
```

Two rules for the caller (M3 worker / dashboard):

- **Lateness is judged at first observation** (the chain has no deposit timestamp). Persist the
  `fetchedAt` of the first `getInvoice` result that has `received` and pass it back on every later read:
  `adapter.getInvoice(accountRef, handle, { firstObservedAt })`. Without it a settled-on-time invoice read
  after expiry classifies as `exception/late` (the transition guard keeps the stored `settled`). The
  watcher's `finalLookMs` (default 1 s) keeps the backoff from straddling expiry.
- **Expired is not final until the late-deposit grace passes.** An absent tip at or after `expiresAt`
  reads `expired` with `final: false` (and `recheckUntil`) for `lateGraceMs` (default 120 s, the time a
  wallet still proving at expiry needs to land its deposit); the watcher keeps polling through that
  window and a deposit seen inside it is `exception/late`. Give the adapter and the watcher the same
  `lateGraceMs`, and plan an M3/M4 reconciliation pass over `expired` attempts for anything later.
- **Never pass `allowSimulation`** from production wiring. It exists for tests and `APP_ENV=local` demos
  over `SimulatedHushhChain`; the adapter refuses a simulated source otherwise.

## What is verified and what is not

Verified here (all in-process `compact-runtime` simulation on our Compact 0.36.1 build of the real
contracts; no Docker, proofs or network): quoting, handle encoding and tampering, classification grid,
watcher backoff / retry / deadline / poke / final pre-expiry look, recipient resolution through the
registry, the simulation gate (refused without `allowSimulation: true` or outside `APP_ENV=local`, labelled
`isSimulation: true` when allowed, unmarked source → `false`), and the full adapter flow: exact deposit
built by the client code → `settled`; merchant inbox scan finds and claims it (funds move, balance drops);
underpay → `partial`; overpay → `excess`; no deposit → `pending` then `expired`; exact deposit first
observed after expiry → `late`, but `settled` again when re-read with the persisted `firstObservedAt`;
garbage ciphertext with the right commitment and
amount → still `settled` and recoverable via `rho`; public state never contains `rho` or any merchant
secret; `verifyWebhook` → 405. Circuit compatibility with the preprod deployment: `test/compat.test.ts`.

Browser island: verified that the Vite bundle (ledger-v9 + onchain-runtime-v4 WASM, top-level await) loads
and runs in headless Chromium through `apps/web` (`/dev/hushh-pay`, Playwright): the pure-circuit commitment
check executes, tampered/mainnet instructions are rejected, and the island reaches "No Midnight wallet
detected"; the DOM flow (connect, network refusal, prover choice, steps, errors, unmount) is covered under
jsdom with a mocked connector. **Not verified**: an actual deposit through Lace / 1AM in a browser (headless
CI cannot approve wallet prompts; `dappConnectorProofProvider`, `dappConnectorWalletProviders` and
`FetchZkConfigProvider` are wired per their 5.0.2 typings but have not been exercised against a real wallet
here), and the Midnight finality guarantee behind the settlement policy.

## Licence and vendoring rationale

Upstream: https://github.com/Kali-Decoder/midnight-hushhprotocol, commit `451c67c` (2026-12-06). The
repository's `packages/sdk/LICENSE` is MIT ("Hushh Protocol contributors"), but the only npm release,
`@nikku876/hushh-sdk@0.1.0`, is published with `"license": "UNLICENSED"` (0.1.1, unreleased, switches the
manifest to MIT with no code change). We therefore do **not** depend on the npm package: the MIT source is
vendored in `vendor/hushh-sdk` with its `LICENSE`, `CHANGELOG.md`, `README.md` and a `NOTICE.md` listing
provenance and every local modification (two import paths and one non-null assertion). Switch to the npm
package once an MIT release exists. Upstream's compiled contract modules are not copied; we recompile.

## Toolchain isolation: why 0.21.0 lives here while the repo is on 0.22.0

Compiled Compact modules call `checkRuntimeVersion(...)` and refuse any other `@midnight-ntwrk/compact-runtime`.
The Hushh contracts on preprod were built with the Ledger 9.1 tuple:

| Component                         | Hushh (this package) | Rest of VeilCommerce |
| --------------------------------- | -------------------- | -------------------- |
| Compact toolchain / language      | 0.36.1 / 0.28.0      | 0.37.0 / 0.29.0      |
| `@midnight-ntwrk/compact-runtime` | 0.21.0 (exact)       | 0.22.0               |
| `@midnight-ntwrk/compact-js`      | 3.0.2                | via midnight-js 6    |
| `@midnightntwrk/midnight-js-*`    | 5.0.2                | 6.0.0                |
| `@midnightntwrk/ledger-v9`        | 1.0.2                | 1.0.2                |

So this workspace package carries its own dependency versions, and `scripts/compile.mjs` selects the
compiler per invocation with `compact compile +0.36.1 ...` (installing it side by side with
`compact update --no-set-default 0.36.1` if missing). The default toolchain (0.37.0) is never changed;
`packages/midnight` and `contracts/purchase-entitlement` are untouched. `test/toolchain.test.ts` asserts the
generated modules check `0.21.0` and the installed runtime is `0.21.0`. Never import this package's compiled
modules from a package on the other runtime.

## Compile and test

```bash
pnpm --filter @veilcommerce/payments-hushh compile      # compact compile +0.36.1 --skip-zk -> src/managed/
pnpm --filter @veilcommerce/payments-hushh compile:zk   # also writes proving/verifier keys (registry link_* keys ~4 MB each)
pnpm --filter @veilcommerce/payments-hushh test         # compiles (--skip-zk) then vitest
pnpm --filter @veilcommerce/payments-hushh typecheck    # strict tsc over src, test and vendor
pnpm --filter @veilcommerce/payments-hushh lint         # eslint (vendor/ and src/managed/ are ignored at the root)
```

A `--skip-zk` pass never throws away prover keys: `scripts/compile.mjs` records each contract's source
SHA-256, toolchain and key presence in `src/managed/<contract>/BUILD.json`, keeps a fresh keyed build as is,
and recompiles only when the source or toolchain changed (stale keys are then dropped with a NOTE pointing
at `compile:zk`). `--if-missing` treats stale output as missing. `TOOLCHAIN.txt` lists the per-contract
mode (`with keys` / `skip-zk`, `(kept)` when reused).

Prerequisite: the Compact CLI (`compact`) on `PATH`; see `contracts/purchase-entitlement/README.md` for the
SHA-256-verified installer recipe. Without the CLI, `typecheck`, `test` and `build` print a loud SKIPPED
banner and exit 0 on developer machines (`--optional`); with `CI=true` or `VEIL_REQUIRE_COMPACT=1` they fail.

Tests (`test/`): `server/*.test.ts` (adapter simulation, classify, handle, quote, rho, network, reader,
watcher), `client/deposit.test.ts`, the ported upstream suites `vendor-vault` / `vendor-registry`,
`compat` (pure-circuit vectors from upstream's own build at `451c67c`) and `toolchain`.

## Deployments (vendored from upstream `midnight/deployments`)

| Network      | `hushh_vault`                                                                                             | `night_registry`                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `preprod`    | `c6c3efd0d1a593cf38b2930f486c7c27accef8062e978a2deceb99cc27a19980`                                        | `e9a499d3952b55d1e2b7bf19fc601553da749d585be740128030aa0ec9c21563` |
| `undeployed` | upstream's localnet addresses; **only valid for their deploy**: our own localnet deploy produces new ones |

Reading preprod state server-side needs a Blockfrost project id in the indexer URL (`HUSHH_INDEXER_URL`,
kept server-side); a browser wallet on preprod reports its own indexer URIs through the DApp connector.
