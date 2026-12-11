# Midnight M0 spike: Compact hello-world + purchase-entitlement design

Date: 2026-12-10. Scope: plan §7 "Implementation spike" and the M0 gate "real local Compact test runs".
Companion research (sources, feasibility matrix): `docs/spikes/midnight-research.md`.
Code: `contracts/purchase-entitlement/`, `packages/midnight/`.

Legend: **DONE/VERIFIED** = executed on this machine today, output pasted below. **NOT DONE** = stated reason.

## 1. Exact versions used

| Component                                | Version                                                      | How verified                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compact` devtools CLI                   | 0.5.3                                                        | `compact --version`                                                                                                                                                                      |
| Compact toolchain                        | **0.37.0** (60d8bf030 2026-12-01)                            | `compact update 0.37.0` (now the default); `compact compile --version`                                                                                                                   |
| Compact language                         | **0.29.0**                                                   | `compact compile --language-version`; `pragma language_version 0.29;` in both sources                                                                                                    |
| Compact runtime                          | **0.22.0**                                                   | `compact compile --runtime-version`; generated `contract/index.js` calls `checkRuntimeVersion('0.22.0')`; `@midnight-ntwrk/compact-runtime@0.22.0` installed                             |
| Midnight.js                              | **6.0.0** (`@midnightntwrk/*`, no hyphen)                    | `midnight-js-contracts`, `-http-client-proof-provider`, `-node-zk-config-provider`, `-protocol`, `-types` 6.0.0 installed (exact)                                                        |
| compact-js / platform-js                 | 6.1.0 / 4.0.0                                                | pinned by `midnight-js-protocol@6.0.0`                                                                                                                                                   |
| ledger-v9 / onchain-runtime-v4 / zkir-v3 | 1.0.2 / 4.0.2 / 3.2.1                                        | single copies resolved by pnpm; since the M0 verification round `pnpm-workspace.yaml` `overrides` enforce ledger-v9 1.0.2 and onchain-runtime-v4 4.0.2 (zkir-v3 is not in the graph yet) |
| Proof server                             | **9.0.2** (`midnightntwrk/proof-server:9.0.2`, 133 MB image) | pulled; `GET /version` = `9.0.2`, `GET /ready` = 200                                                                                                                                     |
| Node.js                                  | 26 (engines say >= 22.12)                                    | compact-runtime, ledger-v9 WASM and Midnight.js 6 all loaded and ran on Node 26 in the proof test                                                                                        |
| pnpm / Vitest / TypeScript               | 12.4.2 / 5.1.2 / 5.9.3                                       | workspace pins                                                                                                                                                                           |

`packages/midnight/src/toolchain.ts` holds the tuple; `contracts/purchase-entitlement/scripts/compile.mjs` exits 2 if `compact compile --version` differs from 0.37.0.

## 2. Commands

```sh
# one-time (pinned release + SHA-256 check; see docs/RUNBOOK.md section 5 for the verified recipe)
curl --proto '=https' --tlsv1.2 -LsSf -o /tmp/compact-installer.sh https://github.com/midnightntwrk/compact/releases/download/compact-v0.5.3/compact-installer.sh
echo "5ad9c8f53dd09c39ebd4290dc47d1742d36b01ad65859eed41e7658ac65bdff8  /tmp/compact-installer.sh" | sha256sum --check && sh /tmp/compact-installer.sh
compact update 0.37.0

# repo root
pnpm contracts:compile            # both contracts, --skip-zk (bindings + ZKIR, no keys), ~0.7 s each
pnpm contracts:test               # compile --skip-zk + Vitest simulation suites (no Docker)
pnpm --filter @veilcommerce/contracts-purchase-entitlement run compile:zk    # + prover/verifier keys
pnpm --filter @veilcommerce/contracts-purchase-entitlement run proof:up      # proof server 9.0.2 on 127.0.0.1:6300
pnpm --filter @veilcommerce/contracts-purchase-entitlement run test:proof    # REAL proof for the counter's `increment`
pnpm --filter @veilcommerce/contracts-purchase-entitlement run proof:down
# full standalone devnet (node + indexer + proof server), NOT run in M0 (see §6):
pnpm --filter @veilcommerce/contracts-purchase-entitlement run env:up / env:down
```

Compiler output goes to `contracts/purchase-entitlement/src/managed/<contract>/{compiler,contract,zkir,keys}`
(gitignored in the package `.gitignore`; the `.compact` sources are committed). Key sizes: counter `increment.prover` 58 KB;
purchase-entitlement keys 44 MB total (3 circuits).

## 3. Test output (DONE/VERIFIED)

`pnpm contracts:test` (simulation, real compiler artifacts, no Docker):

```
compile: hello-world.compact -> src/managed/hello-world (skip-zk, 1884 ms, toolchain 0.37.0)
compile: purchase-entitlement.compact -> src/managed/purchase-entitlement (skip-zk, 1335 ms, toolchain 0.37.0)
 RUN  v5.1.2 .../contracts/purchase-entitlement
 Test Files  2 passed (2)
      Tests  24 passed (24)
   Duration  2.51s
```

Suites: `test/hello-world.sim.test.ts` (counter starts at 0, increments 1 -> 2, `increment` is provable) and
`test/purchase-entitlement.sim.test.ts` (21 cases: pure-helper equivalence with runtime `persistentHash`/`persistentCommit`,
constructor pins pk not sk, issue ok / unauthorized / zeroed-key / duplicate, revoke ok / unknown / double / unauthorized,
proveEntitlement ok / fresh challenge ok / replayed challenge / wrong secret / wrong salt / wrong scope or id / revoked /
never issued, and a public-state walk asserting no secret, salt, scope, entitlement id or challenge appears anywhere).

`pnpm run test:proof` against `midnightntwrk/proof-server:9.0.2` (DONE/VERIFIED, one real proof):

```
 Test Files  1 passed (1)
      Tests  3 passed (3)
   Duration  7.79s
proof-server log:
  POST /check HTTP/1.1; took 0.008277s
  midnight_base_crypto::data_provider: Fetching public parameters for k=6 - verified correct.
  midnight_transient_crypto::proofs: proof created; verifying to make sure
  midnight_transient_crypto::proofs: proof ok
  POST /prove HTTP/1.1; took 6.504458s
container memory during proving: < 8 MiB reported by `docker stats` (k=6 circuit); host had ~3.9 GB free
```

The proven transaction deserialises with ledger-v9 `Transaction` and still names the `increment` entry point.
This used `createUnprovenDeployTxFromVerifierKeys` + `createUnprovenCallTxFromInitialStates` (Midnight.js 6, fully offline)
and `httpClientProofProvider(...).proveTx(...)` - the same path a real submission takes minus balancing and submission.

Root gate after the spike: `turbo run lint typecheck test` = 43/43 tasks pass; prettier clean on both packages.

## 4. What the entitlement spike proved vs. did not

Proved (in simulation, with real compiled circuits):

- **Issuer authorization** via witness secret + `persistentHash([pad(32,"veil:issuer:pk:v0"), sk])` compared to a public `issuer` cell. An attacker private state and a zeroed key are rejected with `failed assert: not issuer`. `ownPublicKey()` was deliberately **not** used (prover-controlled, documented as unsafe for auth).
- **Unique issuance**: `Set<Bytes<32>>` membership check + insert; duplicate rejected.
- **Issuer-only revocation** into a second public set; unknown and double revocations rejected.
- **Holder binding**: `proveEntitlement` reopens `persistentCommit([domain, holderSecret, scope, entitlementId], salt)` from two witnesses (`holderSecret`, `entitlementSalt`); wrong secret, wrong salt, wrong scope/id, revoked and never-issued all fail with distinct messages.
- **Challenge binding / anti-replay**: nullifier `persistentHash([domain, challenge, holderSecret])` inserted into a public set; the same challenge twice is rejected, a fresh challenge succeeds.
- **No leakage of raw private values**: the public ledger after issue + prove + revoke contains exactly `issuer`, `commitments[0]`, `revoked[0]`, `nullifiers[0]` and none of them contains the issuer sk, holder secret, salt, scope, entitlement id or challenge (containment check, not just equality).
- **Real proving works** for the toolchain/runtime/proof-server tuple (counter circuit, k=6, 6.5 s).

Not proved / not done:

- No deployment, no submission, no indexer read-back (full standalone network not started, §6). The M0 gate "real local Compact test runs" is met by compiled-artifact simulation + one real proof-server proof, not by an on-chain transaction.
- No real proof was generated for the purchase-entitlement circuits themselves (keys compile fine; proving them was skipped to keep the run short - `test:proof` can be pointed at `proveEntitlement` in M5 with the same pattern).
- Issuer key rotation, recovery/reissue, epoch-scoped nullifiers and Merkle-tree anonymity (below) are not in the spike contract.
- Nothing was tested in a browser, with Lace, or inside Next.js.

## 5. Plan §7 feasibility findings

| Topic                                | Finding                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Holder binding                       | **Supported and demonstrated.** Opening = (holderSecret, salt) in private state; `persistentCommit` is the documented salted commitment primitive. The holder secret must be generated once per device with `crypto.getRandomValues` and kept in `levelPrivateStateProvider` (M5); loss means authenticated revoke + reissue.                                                  |
| Revocation                           | **Supported, public.** Any `Set`/`Map` key is public, so a revocation reveals that _that commitment_ was revoked. Acceptable for the MVP (plan allows it); to reduce linkability M5 can key `revoked` by a separate revocation handle `persistentHash([domain, commitment])` instead of the commitment.                                                                        |
| Challenge binding / replay           | **Supported and demonstrated** with a nullifier set. Replay fails locally before proving. Nullifier sets grow forever: scope per epoch (e.g. `persistentHash([domain, epoch, challenge, sk])` + per-epoch set) in M5. A "stale proof" cannot be expressed as a time check in this spike (no `blockTimeLt` used); M5 can add `blockTimeLt(deadline)` to `proveEntitlement`.     |
| Off-chain / local proof verification | **Not available.** Midnight.js 6 only exposes proving (`/check`, `/prove`) and submission; proofs are verified by the network at inclusion. There is no verifier-side API for a merchant backend to check a standalone proof, so `proveEntitlement` is a **state-changing transaction** (DUST fee, confirmation latency, public metadata). The plan's fallback clause applies. |
| Leakage of the minimal design        | `proveEntitlement` must `disclose()` the commitment to call `Set.member`, so each proof **links to its issuance event** on chain; circuit names (`entryPoint`), block timing and the fee wallet are public; revocations are public. No order ids, emails, amounts, SKUs or payment hashes are ever written (verified by the ledger walk).                                      |
| Anonymity fix (M5)                   | Replace `Set` membership with `HistoricMerkleTree<n, Bytes<32>>` + `MerkleTreePath` argument + `checkRoot(merkleTreePathRoot(path))` **and** the mandatory binding `assert(path.leaf == recomputedCommitment)`; then only the root is disclosed and the anonymity set = tree size. Revocation then needs a separate handle set or `insertIndexDefault`.                        |
| Issuer-signed attestations           | Supported alternative to on-chain `issue` per entitlement: `jubjubSchnorrVerify` in-circuit with runtime-side signing. Reduces issuer tx load; evaluate in M5.                                                                                                                                                                                                                 |
| Caller auth primitives               | `kernel.caller()` is only meaningful for contract-to-contract calls; `ownPublicKey()` unsafe for auth. Witness-secret pattern is the documented approach and is what the spike uses.                                                                                                                                                                                           |
| Toolchain stability                  | Toolchain 0.37.0 release notes warn recompiles can change verifier keys. Deploy with a maintenance authority (`signingKey` in deploy options; `submitInsertVerifierKeyTx`/`submitRemoveVerifierKeyTx`) and record `compiler/contract-manifest.json` hashes per deployment.                                                                                                     |

## 6. Blockers and open questions

1. **Full standalone network not executed** (node 2.1.101 + indexer 4.4.101 + proof server): host had ~3.5-3.9 GB free; node/indexer memory is unverified and other agents were building concurrently. `compose.midnight.yml` (`--profile network`) and `env:up`/`env:down` are ready; a `test:local` (deploy + `submitCallTx` + indexer read-back, pattern in `midnight-research.md` §6) is the next step and is the real "deployed on local devnet" evidence plan §7 asks for.
2. **Root-file follow-ups for the root owner** (not changed by this spike): `.env.example` uses `/api/v1/graphql` for `MIDNIGHT_INDEXER_URL`/`_WS_URL`; indexer 4.4.x serves `/api/v4/graphql` and `/api/v4/graphql/ws` (presets in `packages/midnight` use v4). Overrides for `@midnightntwrk/ledger-v9 1.0.2` and `onchain-runtime-v4 4.0.2` were added to `pnpm-workspace.yaml` in the M0 verification round (`zkir-v3` follows when a dependency pulls it in). Add `**/managed/`, `midnight-level-db/`, `.wallet-state/` to the root `.gitignore` if desired (the package `.gitignore` already covers `src/managed/`).
3. **Node 26**: everything ran, but the Midnight.js engines field says >= 22.12 and the hello-world docs say "Node 22 or 24". Wallet SDK 2.0.1 (M5) is untested on Node 26; consider Node 22 LTS for the issuer service container.
4. **Public test network**: Preview is the only token-free network (`rpc.preview.midnight.network`, `indexer.preview.midnight.network/api/v4/graphql`, faucet). Preprod and mainnet need a Blockfrost project id; the plan's "Preprod" step should become "Preview first".
5. **Next.js + ledger WASM**: no official recipe; M5 risk (below).
6. `compile` (`--skip-zk`) rewrites `src/managed/<contract>/` and drops `keys/`; `test:proof` re-runs the full compile automatically when keys are missing (`--if-missing`).

## 7. Recommended M5 approach

1. Contract: evolve `purchase-entitlement.compact` to `HistoricMerkleTree` membership with bound path (anonymity), revocation-handle set, epoch-scoped nullifiers, `blockTimeLt` deadline on `proveEntitlement`, `rotateIssuer(newPk)` guarded by the current issuer, and version/domain constants. Keep the simulation suite as the fast gate and add privacy walks per circuit.
2. Verification model: treat `proveEntitlement` as an on-chain transaction submitted by the buyer's wallet (Lace via DApp Connector 4.1, local proof server at `localhost:6300` or `getProvingProvider()`); the merchant backend reads the nullifier/public state back through the indexer to grant access. Document DUST cost, confirmation time and public metadata in the product copy; do not claim anonymity.
3. Issuer: `apps/privacy-issuer` uses Midnight.js 6 Node providers (`indexerPublicDataProvider`, `httpClientProofProvider`, `NodeZkConfigProvider`, `levelPrivateStateProvider`) and a Wallet SDK 2.0.1 / testkit-style wallet built from an env-referenced secret (`ISSUER_SECRET_REF`), reconciling uncertain submissions by commitment before resubmitting. Local devnet first (`env:up`), then Preview.
4. Buyer UI: keep `@midnightntwrk/*` and the ledger WASM out of the Next.js bundle; ship the wallet/claim UI as a client-only island loaded with `next/dynamic({ ssr:false })` and spike webpack `asyncWebAssembly` + Buffer/process polyfills early in M5; fall back to a separate Vite app generated from `midnight-examples` templates if bundling fails.
5. Evidence to record per deployment: network id, contract address, source commit, `compiler/contract-info.json` + `contract-manifest.json` hashes, toolchain version, deploy tx id.
