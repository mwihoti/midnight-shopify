# Midnight toolchain research (M0 spike)

Date: 2026-12-10. Research-only. Nothing else in this repo was written by this spike.
Scratch work (reference clones, a throwaway compile + Vitest run) lives in `/tmp/midnight-ref/`.

Legend: **VERIFIED** = checked against a primary source or executed locally today. **UNVERIFIED** = stated by docs/third parties but not reproduced here.

---

## 0. TL;DR for the next agent

1. The plan's tuple (toolchain 0.37.0 / language 0.29.0 / compact-runtime 0.22.0 / Midnight.js 6.0.0 / proof server 9.0.2) is **correct** (VERIFIED against the compatibility matrix and npm), **but the plan is missing one critical fact**: Midnight.js 6 is published under the npm scope **`@midnightntwrk`** (no hyphen). `@midnight-ntwrk/midnight-js-*` stops at **5.0.1** and does not accept 0.37.0 artifacts. Only `@midnight-ntwrk/compact-runtime` keeps the hyphenated scope.
2. Cheapest REAL local test = compile with `compact compile --skip-zk` (0.7 s) and run the generated `contract/index.js` under Vitest with `@midnight-ntwrk/compact-runtime@0.22.0`. No Docker, no proofs. **VERIFIED locally today: 5/5 tests pass in 584 ms** (section 5).
3. Full local network = 3 Docker images (`midnightntwrk/midnight-node:2.1.101`, `midnightntwrk/indexer-standalone:4.4.101`, `midnightntwrk/proof-server:9.0.2`) via Compose; the official `example-hello-world` repo is the reference harness (section 6). Not executed today (RAM budget).
4. Plan §7 feasibility: commitments / nullifiers / Merkle membership / issuer-gated writes are all supported and documented. **Not supported:** off-chain/local proof _verification_ by a verifier and verifying foreign proofs inside a circuit. Every "proveEntitlement" in the plan's sense is an on-chain transaction (section 7).
5. `compact` 0.37.0 is now downloaded on this machine (`compact update --no-set-default 0.37.0`); default remains 0.31.1. Use `compact compile +0.37.0 ...` or run `compact update 0.37.0` to make it default.

---

## 1. Verified version tuple (ledger 9 networks, as of 2026-12-04 matrix)

Source: https://docs.midnight.network/relnotes/support-matrix (fetched 2026-12-10). Cross-checked with `npm view` on 2026-12-10 and with `midnightntwrk/midnight-examples/toolchain.json` (commit `0bccfc8`, 2026-12-10).

| Component                             | Version  | npm / image name                                                                       | npm `latest` today           | Status                                                                                                                                                                                                   |
| ------------------------------------- | -------- | -------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compact devtools CLI (`compact`)      | 0.5.3    | installer script (GitHub `midnightntwrk/compact`)                                      | n/a                          | VERIFIED (`compact --version` = 0.5.3)                                                                                                                                                                   |
| Compact toolchain (`compact compile`) | 0.37.0   | `compact update 0.37.0`                                                                | n/a                          | VERIFIED (`compact compile +0.37.0 --version` = `0.37.0 (60d8bf030 2026-12-01)`)                                                                                                                         |
| Compact language version              | 0.29.0   | `pragma language_version 0.29;`                                                        | n/a                          | VERIFIED (`--language-version` = 0.29.0)                                                                                                                                                                 |
| Compact runtime                       | 0.22.0   | **`@midnight-ntwrk/compact-runtime`** (hyphen kept)                                    | 0.22.0                       | VERIFIED (`--runtime-version` = 0.22.0; generated `index.js` calls `checkRuntimeVersion('0.22.0')`)                                                                                                      |
| ZKIR                                  | 3.2.1    | `@midnightntwrk/zkir-v3`                                                               | —                            | VERIFIED (`--ledger-version` prints `zkir-3.2.1`)                                                                                                                                                        |
| Midnight.js                           | 6.0.0    | **`@midnightntwrk/midnight-js`** and `@midnightntwrk/midnight-js-*`                    | 6.0.0 (published 2026-12-03) | VERIFIED                                                                                                                                                                                                 |
| testkit-js                            | 6.0.0    | `@midnightntwrk/testkit-js`                                                            | 6.0.0                        | VERIFIED                                                                                                                                                                                                 |
| Compact JS                            | 6.1.0    | `@midnightntwrk/compact-js`                                                            | 6.1.0                        | VERIFIED                                                                                                                                                                                                 |
| Platform JS                           | 4.0.0    | `@midnightntwrk/platform-js`                                                           | 4.0.0                        | VERIFIED                                                                                                                                                                                                 |
| On-chain runtime                      | 4.0.2    | `@midnightntwrk/onchain-runtime-v4`                                                    | 4.0.2                        | VERIFIED                                                                                                                                                                                                 |
| Ledger (client pkg)                   | 1.0.2    | `@midnightntwrk/ledger-v9`                                                             | 1.0.2                        | VERIFIED (pinned by midnight-js-protocol 6.0.0)                                                                                                                                                          |
| Wallet SDK                            | 2.0.1    | `@midnightntwrk/wallet-sdk`                                                            | 2.0.1                        | VERIFIED                                                                                                                                                                                                 |
| DApp Connector API                    | 4.1.0    | `@midnightntwrk/dapp-connector-api` (mirrored as `@midnight-ntwrk/dapp-connector-api`) | 4.1.0                        | VERIFIED                                                                                                                                                                                                 |
| Proof server                          | 9.0.2    | `midnightntwrk/proof-server:9.0.2` (linux/amd64 + arm64)                               | —                            | VERIFIED manifest exists                                                                                                                                                                                 |
| Indexer (standalone)                  | 4.4.101  | `midnightntwrk/indexer-standalone:4.4.101`                                             | —                            | VERIFIED manifest exists                                                                                                                                                                                 |
| Node                                  | 2.1.101  | `midnightntwrk/midnight-node:2.1.101`                                                  | —                            | VERIFIED manifest exists                                                                                                                                                                                 |
| Node.js                               | >= 22.12 | —                                                                                      | —                            | VERIFIED (`engines` of `@midnightntwrk/midnight-js@6.0.0`); hello-world docs: "Node 22 or 24; dependencies don't install on Node 23". Node 26 on this machine is UNVERIFIED against the wallet SDK WASM. |

### Dependency pins inside Midnight.js 6.0.0 (from `npm view @midnightntwrk/midnight-js-protocol@6.0.0 dependencies`)

```
@midnightntwrk/ledger-v9            1.0.2
@midnightntwrk/compact-js           6.1.0
@midnightntwrk/platform-js          4.0.0
@midnight-ntwrk/compact-runtime     0.22.0
@midnightntwrk/onchain-runtime-v4   4.0.2
@midnightntwrk/ledger-v8            8.1.3        (ledger-8 era read support only)
compact-runtime-ledger8             npm:@midnight-ntwrk/compact-runtime@0.16.0 (alias, ignore)
@midnight-ntwrk/onchain-runtime-v3  ^3.0.0       (ledger-8 era only)
effect                              ^3.22.1
```

`@midnight-ntwrk/compact-runtime@0.22.0` itself depends on `@midnightntwrk/onchain-runtime-v4 ^4.0.2`. The official examples add package-manager overrides to pin a single copy:

```json
"overrides": { "@midnightntwrk/ledger-v9": "1.0.2", "@midnightntwrk/onchain-runtime-v4": "4.0.2", "@midnightntwrk/zkir-v3": "3.2.1", "@midnightntwrk/wallet-sdk": "2.0.1" }
```

(pnpm equivalent: `pnpm.overrides` in the root package.json. Root change: needs the root-file owner; see "Root changes requested" at the end.)

### Known incompatible combinations (from the matrix; relevant subset)

- Toolchain 0.37.0 + compact-runtime 0.21.0 (or 0.36.x + 0.22.0): import throws `Version mismatch: compiled code expects 0.22.0, runtime is 0.21.0`.
- Midnight.js 5.x + toolchain 0.37.0 artifacts: `EraMismatchError` reason `unknown-artifact-runtime-version`. Midnight.js 6 + 0.36.x artifacts: same error. So Midnight.js and toolchain move together.
- Midnight.js 4.1.1, wallet SDK 1.x, proof server 8.x, toolchain 0.31.1 for _new_ deployments: all refused on every public network (ledger 9 since 2026-11-06/07/09).
- **The plan's §14 reference `docs/guides/node-server-wallet` is a ledger-8 page** (0.31.1 / Midnight.js 4.1.1 / `@midnightntwrk/wallet-sdk` 1.2.0) and carries a banner saying so. Use it for structure only; take versions and APIs from `example-hello-world` (section 6).
- `/compact/test-and-debug` code samples use an obsolete hand-built context shape; the `compact-javascript-runtime` guide explicitly says so. Use `createConstructorContext` / `createCircuitContext` (section 5).

### Reference repos (GitHub org is `midnightntwrk`, no hyphen)

- `midnightntwrk/example-counter`, `example-bboard`, `create-mn-app`, `midnight-local-dev`: **ARCHIVED** (2026-08 to 2026-11). Do not use.
- `https://github.com/midnightntwrk/example-hello-world` (commit `053b0b7`, 2026-12-10): the hello-world used by the docs. Yarn 1.22.22, Vitest 4.1.11, Midnight.js 6.0.0, testkit-js 6.0.0, wallet-sdk 2.0.1. Cloned to `/tmp/midnight-ref/example-hello-world`.
- `https://github.com/midnightntwrk/midnight-examples` (commit `0bccfc8`, 2026-12-10): npm-workspaces monorepo, pinned to the same tuple via `toolchain.json`; 12 examples (`hello-world`, `private-bid`, `voting`, `zk-loan`, `leaderboard`, `battleship`, `private-party`, `private-tip-jar`, `shielded-chips`, `silent-auction`, `token-transfers`, `calculator`) plus `packages/sim` (in-memory harness) and `docs/compact-gotchas.md`. Cloned to `/tmp/midnight-ref/midnight-examples`. Its `AGENTS.md`: "Do not trust memory for Midnight/Compact APIs... Treat green examples as ground truth."
- `midnightntwrk/midnight-js` main (commit `17ba88c`) = monorepo version 6.0.0; packages: `midnight-js`, `-types`, `-utils`, `-contracts`, `-protocol`, `-compact`, `-indexer-public-data-provider`, `-http-client-proof-provider`, `-dapp-connector-proof-provider`, `-fetch-zk-config-provider`, `-node-zk-config-provider`, `-level-private-state-provider`, `-bundled-contract-module-provider`, `-logger-provider` (deprecated in 6.0.0: pass a pino instance directly).

---

## 2. Compact CLI: install and compile invocation

Install (docs `getting-started/installation`):

```sh
# Official docs show `releases/latest/download/...| sh`; this repo pins the release tag (compact-v0.5.3)
# and verifies the installer's SHA-256 before running it (ADR-0008; recipe in docs/RUNBOOK.md section 5).
curl --proto '=https' --tlsv1.2 -LsSf https://github.com/midnightntwrk/compact/releases/download/compact-v0.5.3/compact-installer.sh | sh
compact update 0.37.0            # pins + sets default. Bare `compact update` may fetch a newer, not-yet-deployed toolchain: do not.
compact compile --version        # 0.37.0
```

State on this machine (VERIFIED): `~/.local/bin/compact` 0.5.3; `compact list` shows `0.37.0` and `0.31.1` installed, **default still 0.31.1**. Either run `compact update 0.37.0` (recommended; the examples assume default = 0.37.0) or prefix every call with `+0.37.0`.

`compact compile` flags (from `compact compile +0.37.0 --help`, VERIFIED):

```
compact compile [+<toolchain>] [flags] <source.compact> <target-dir>
  --skip-zk                     skip proving-key generation (fast; enough for typecheck + runtime simulation tests)
  --version | --language-version | --runtime-version | --ledger-version
  --no-communications-commitment, --sourceRoot <v>, --compact-path <dirs>, --vscode, --trace-search, --trace-passes
```

Measured today on `contract/hello.compact` (2 impure circuits, k small): `--skip-zk` 0.69 s wall; full compile 5.1 s wall; prover keys 11.3 MB each, verifier keys 2.1 KB.

Output layout (VERIFIED):

```
<target-dir>/
  compiler/contract-info.json        circuits, witnesses, ledger fields, "runtime-version": "0.22.0"
  compiler/contract-manifest.json    file hashes; Midnight.js 6 reads it to pick the ledger era + verify artifacts
  contract/index.js                  ESM; first line: import * as __compactRuntime from '@midnight-ntwrk/compact-runtime'; checkRuntimeVersion('0.22.0')
  contract/index.d.ts
  contract/index.js.map              (points at stdlib sources the compiler does not emit -> harmless Vitest warning)
  zkir/<circuit>.zkir  zkir/<circuit>.bzkir
  keys/<circuit>.prover  keys/<circuit>.verifier     (absent with --skip-zk)
```

Generated TypeScript surface (VERIFIED from the spike's `index.d.ts`):

```ts
export type Witnesses<PS> = { issuerSecretKey(context: WitnessContext<Ledger, PS>): [PS, Uint8Array]; }
export type ImpureCircuits<PS> = { issue(context: CircuitContext<PS>, commitment_0: Uint8Array): Promise<CircuitResults<PS, []>>; ... }
export type Ledger = { readonly issuer: Uint8Array; commitments: { isEmpty(): boolean; size(): bigint; member(e: Uint8Array): boolean; [Symbol.iterator](): Iterator<Uint8Array> }; ... }
export declare class Contract<PS = any, W extends Witnesses<PS> = Witnesses<PS>> {
  constructor(witnesses: W);
  initialState(context: ConstructorContext<PS>, issuerPk_0: Uint8Array): Promise<ConstructorResult<PS>>;
  impureCircuits: ImpureCircuits<PS>; circuits; provableCircuits;
}
export declare function ledger(state: StateValue | ChargedState): Ledger;
export declare const pureCircuits: PureCircuits; export declare const expectedVk, circuitSignatures, declaredInterfaces;
```

Type mapping: `Bytes<32>` -> `Uint8Array`, `Uint<n>` -> `bigint`, `Boolean` -> `boolean`, `Opaque<"string">` -> `string`. Constructor and circuits are **async** (since runtime 0.20). Generated files are regenerated every compile; `contract/managed/` is gitignored in every official example and the `.compact` source is committed.

---

## 3. ESM import of the generated binding

Both official shapes work; midnight-examples uses the second.

```ts
// contracts/purchase-entitlement/src/index.ts  (ESM, "type":"module", moduleResolution bundler or NodeNext)
import { CompiledContract } from '@midnightntwrk/midnight-js-protocol/v9/compact-js';
import path from 'node:path';
export {
  Contract,
  ledger,
  pureCircuits,
  type Witnesses,
  type Ledger,
} from './managed/purchase-entitlement/contract/index.js';
import { Contract } from './managed/purchase-entitlement/contract/index.js';
import { witnesses } from './witnesses.js';

export const zkConfigPath = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  'managed',
  'purchase-entitlement',
);
export const CompiledPurchaseEntitlement = CompiledContract.make(
  'PurchaseEntitlement',
  Contract,
).pipe(
  CompiledContract.withWitnesses(witnesses), // or CompiledContract.withVacantWitnesses when the contract declares none
  CompiledContract.withCompiledFileAssets(zkConfigPath),
);
```

Example tsconfig used by the official examples (VERIFIED, `midnight-examples/tsconfig.base.json`): `target ES2022, module ES2022, moduleResolution bundler, strict, esModuleInterop, skipLibCheck, isolatedModules, verbatimModuleSyntax, noEmit`. The `.js` extension in the import is required. `@midnightntwrk/midnight-js-protocol` exports subpaths `./v9/compact-runtime`, `./v9/compact-js`, `./v9`, `./prove`, `./errors`, `./version`, etc. (VERIFIED via `npm view`).

Witness / private-state shape (VERIFIED, docs `guides/private-state-witnesses` and `midnight-examples/examples/private-bid/contract/witnesses.ts`):

```ts
import type { WitnessContext } from '@midnight-ntwrk/compact-runtime';
import type { Ledger, Witnesses } from './managed/purchase-entitlement/contract/index.js';

export type PrivateState = { readonly secretKey: Uint8Array }; // 32 bytes, crypto.getRandomValues, never Math.random
export const witnesses: Witnesses<PrivateState> = {
  // name must equal the Compact `witness` name; returns [nextPrivateState, value]
  issuerSecretKey: ({ privateState }: WitnessContext<Ledger, PrivateState>) => [
    privateState,
    privateState.secretKey,
  ],
};
```

`WitnessContext` carries `ledger` (typed view), `privateState`, `contractAddress`. A witness that returns fresh randomness each call is a documented pitfall: generate once, store in private state, return the stored value. `contract/witnesses.ts` must not import `node:*` if it is reused in the browser (midnight-examples rule).

---

## 4. Cheapest REAL local test: comparison

| Option                                                                                 | Needs Docker | Proves              | Wall time (observed/official)                                                                   | What it tests                                                                              |
| -------------------------------------------------------------------------------------- | ------------ | ------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| (a) Vitest + `--skip-zk` compile + `@midnight-ntwrk/compact-runtime`                   | No           | No                  | compile 0.7 s, tests < 1 s (VERIFIED today)                                                     | circuit logic, every `assert`, witness wiring, public-ledger contents (privacy invariants) |
| (b) proof-server only (`docker compose up proof-server`) + `httpClientProvingProvider` | 1 container  | Yes (real ZK proof) | proof 0.65 s at k=13, 194 MiB; 4 s / 1.3 GiB at k=16 (docs sizing table)                        | that the circuit proves with its keys; does not deploy or submit                           |
| (c) full standalone network (node + indexer + proof server) + testkit wallet           | 3 containers | Yes                 | docs show hello-world: 2 tests in ~38 s after sync; `env:up` wait + `wait:dust` tens of seconds | deploy, submit, indexer read-back = the "real local Compact test" gate in plan §8 M0       |

Recommendation for CI and the inner loop: (a) on every push (seconds, no Docker). (c) as a separate opt-in job / `pnpm contracts:test:local` gated on Docker; it is the M0 acceptance evidence. (b) is only useful as a proof-server smoke test (`GET /version` = `9.0.2`, `GET /ready`).

RAM note: this host currently has ~3.8 GB available. Proof server peak memory depends on circuit size `k` (table above). The docs' sizing run gave Docker 7.6 GiB; the node and indexer memory is UNVERIFIED. Run (c) only with nothing else heavy running, and stop containers afterwards (`docker compose down`).

---

## 5. Recipe (a): Vitest + compact-runtime simulation (VERIFIED end to end today in `/tmp/midnight-ref/spike`)

Files (adapt paths to `contracts/purchase-entitlement/`):

`package.json` (workspace `@veilcommerce/contracts-purchase-entitlement`)

```json
{
  "name": "@veilcommerce/contracts-purchase-entitlement",
  "type": "module",
  "scripts": {
    "compile": "compact compile +0.37.0 src/purchase-entitlement.compact src/managed/purchase-entitlement",
    "compile:fast": "compact compile +0.37.0 --skip-zk src/purchase-entitlement.compact src/managed/purchase-entitlement",
    "build": "pnpm run compile:fast",
    "typecheck": "tsc --noEmit -p .",
    "lint": "eslint .",
    "test": "pnpm run compile:fast && vitest run"
  },
  "dependencies": { "@midnight-ntwrk/compact-runtime": "0.22.0" },
  "devDependencies": { "vitest": "4.1.11", "typescript": "5.9.3" }
}
```

(Drop `+0.37.0` once `compact update 0.37.0` has made it the default. Keep `src/managed/` gitignored. The spike used exactly these two dependency versions plus the two `overrides` from section 1; `npm install` added 51 packages.)

`src/purchase-entitlement.compact` (the spike contract compiled today; a minimal issuer-gated commitment set, M0 placeholder, not the §7 design)

```compact
pragma language_version 0.29;
import CompactStandardLibrary;

export ledger issuer: Bytes<32>;
export ledger commitments: Set<Bytes<32>>;
export ledger revoked: Set<Bytes<32>>;

witness issuerSecretKey(): Bytes<32>;

circuit derivePk(sk: Bytes<32>): Bytes<32> {
  return persistentHash<Vector<2, Bytes<32>>>([pad(32, "veil:issuer:pk"), sk]);
}

constructor(issuerPk: Bytes<32>) { issuer = disclose(issuerPk); }

export circuit issue(commitment: Bytes<32>): [] {
  assert(derivePk(issuerSecretKey()) == issuer, "not issuer");
  const c = disclose(commitment);
  assert(!commitments.member(c), "duplicate commitment");
  commitments.insert(c);
}

export circuit revoke(commitment: Bytes<32>): [] {
  assert(derivePk(issuerSecretKey()) == issuer, "not issuer");
  const c = disclose(commitment);
  assert(commitments.member(c), "unknown commitment");
  revoked.insert(c);
}
```

`test/purchase-entitlement.sim.test.ts` (this exact file passed 5/5 today)

```ts
// SIMULATION ONLY: runs the compiled contract's JS with @midnight-ntwrk/compact-runtime. No proofs, no node, no indexer.
import { describe, it, expect } from 'vitest';
import * as RT from '@midnight-ntwrk/compact-runtime';
import {
  Contract,
  ledger,
  type Witnesses,
} from '../src/managed/purchase-entitlement/contract/index.js';

type PS = { readonly sk: Uint8Array };
const key = (n: number) => {
  const a = new Uint8Array(32);
  a[31] = n;
  return a;
};
const ISSUER_SK = key(1),
  ATTACKER_SK = key(2);
const COIN = '00'.repeat(32); // zeroed coin public key: fine off-chain
const ADDR = RT.sampleContractAddress(); // kernel.self() in the simulation

const witnesses: Witnesses<PS> = {
  issuerSecretKey: ({ privateState }) => [privateState, privateState.sk],
};

// Same hash the circuit computes: persistentHash<Vector<2,Bytes<32>>>([pad(32,"veil:issuer:pk"), sk])
const pad32 = (s: string) => {
  const a = new Uint8Array(32);
  a.set(new TextEncoder().encode(s));
  return a;
};
const derivePk = (sk: Uint8Array) =>
  RT.persistentHash(new RT.CompactTypeVector(2, new RT.CompactTypeBytes(32)), [
    pad32('veil:issuer:pk'),
    sk,
  ]);

async function deploy(sk: Uint8Array) {
  const contract = new Contract<PS>(witnesses);
  const ctor = await contract.initialState(
    RT.createConstructorContext<PS>({ sk }, COIN),
    derivePk(ISSUER_SK),
  );
  const ctx = RT.createCircuitContext<PS>({
    circuitId: 'issue',
    contractAddress: ADDR,
    coinPublicKeyOrZswapState: COIN,
    contractState: ctor.currentContractState,
    privateState: { sk },
  });
  return { contract, ctx };
}
const withCircuit = <T>(ctx: T & { callContext: object }, circuitId: string) => ({
  ...ctx,
  callContext: { ...ctx.callContext, circuitId },
});

describe('issuer-gated commitment set (compact-runtime simulation)', () => {
  it('issuer can issue; commitment lands in public state', async () => {
    const { contract, ctx } = await deploy(ISSUER_SK);
    const r = await contract.impureCircuits.issue(ctx, key(42));
    const l = ledger(r.context.callContext.currentQueryContext.state);
    expect(l.commitments.member(key(42))).toBe(true);
    expect(l.commitments.size()).toBe(1n);
  });
  it('rejects duplicate issuance', async () => {
    const { contract, ctx } = await deploy(ISSUER_SK);
    const r = await contract.impureCircuits.issue(ctx, key(42));
    await expect(
      contract.impureCircuits.issue(withCircuit(r.context, 'issue'), key(42)),
    ).rejects.toThrow('duplicate commitment');
  });
  it('rejects a non-issuer', async () => {
    const { contract, ctx } = await deploy(ATTACKER_SK);
    await expect(contract.impureCircuits.issue(ctx, key(7))).rejects.toThrow('not issuer');
  });
  it('revoke needs a known commitment', async () => {
    const { contract, ctx } = await deploy(ISSUER_SK);
    await expect(
      contract.impureCircuits.revoke(withCircuit(ctx, 'revoke'), key(9)),
    ).rejects.toThrow('unknown commitment');
  });
  it('issuer secret never appears in public state', async () => {
    const { contract, ctx } = await deploy(ISSUER_SK);
    const l = ledger(
      (await contract.impureCircuits.issue(ctx, key(42))).context.callContext.currentQueryContext
        .state,
    );
    const skHex = Buffer.from(ISSUER_SK).toString('hex');
    expect(Buffer.from(l.issuer).toString('hex')).not.toBe(skHex);
    for (const c of l.commitments) expect(Buffer.from(c).toString('hex')).not.toBe(skHex);
  });
});
```

Observed output: `Test Files 1 passed (1) / Tests 5 passed (5) / Duration 584ms`, plus the harmless warning `Sourcemap for ".../contract/index.js" points to missing source files`.

Key API facts (docs `guides/compact-javascript-runtime`, VERIFIED by execution):

- `new Contract(witnesses)` throws `does not contain a function-valued field named <w>` if a witness is missing.
- `initialState(createConstructorContext(privateState, coinPublicKeyHex), ...ctorArgs)` is async.
- `createCircuitContext({ circuitId, contractAddress, coinPublicKeyOrZswapState, contractState, privateState, time? })`: `time` (seconds) drives `blockTimeLt/…`. From 0.37.0 it throws `CompactError` on an invalid contract address.
- Call result: `{ result, context, gasCost }`; next call reuses `context` with `callContext.circuitId` changed; swap `callContext.currentPrivateState` to simulate an attacker; read state with `ledger(context.callContext.currentQueryContext.state)`.
- A failed `assert` rejects with `failed assert: <message>` (before any proving).
- Optional: copy `midnight-examples/packages/sim/src/{sim,privacy}.ts` (Apache-2.0, 180 lines) for `Sim.deploy/.call/.as`, `expectRejects`, `assertNotInPublicState`. Note it imports `@midnightntwrk/midnight-js-protocol/v9/compact-runtime` rather than `@midnight-ntwrk/compact-runtime`; either works, but then `@midnightntwrk/midnight-js-protocol@6.0.0` becomes a dependency.

---

## 6. Recipe (c): full local network (standalone Compose) — from `midnightntwrk/example-hello-world@053b0b7` (NOT executed today)

`compose.yml` (verbatim images; the sha256 pins are from the standalone repo, the monorepo copy omits them)

```yaml
services:
  proof-server:
    image: 'midnightntwrk/proof-server:9.0.2'
    command: ['midnight-proof-server', '-v']
    ports: ['127.0.0.1:6300:6300']
    environment: { RUST_BACKTRACE: 'full' }
    healthcheck: { test: ['CMD-SHELL', 'echo > /dev/tcp/127.0.0.1/6300'], interval: 10s, timeout: 5s, retries: 20, start_period: 10s }
  indexer:
    image: 'midnightntwrk/indexer-standalone:4.4.101'
    restart: on-failure
    ports: ['127.0.0.1:8088:8088']
    environment:
      RUST_LOG: 'indexer=info,chain_indexer=info,indexer_api=info,wallet_indexer=info,indexer_common=info,fastrace_opentelemetry=off,info'
      APP__INFRA__NODE__URL: 'ws://node:9944'
      APP__APPLICATION__NETWORK_ID: 'undeployed'
      APP__INFRA__STORAGE__PASSWORD: 'indexer'
      APP__INFRA__PUB_SUB__PASSWORD: 'indexer'
      APP__INFRA__LEDGER_STATE_STORAGE__PASSWORD: 'indexer'
      APP__INFRA__SECRET: '303132333435363738393031323334353637383930313233343536373839303132'   # dev-only, from the official example
      APP__INFRA__SPO_NODE__URL: 'ws://node:9944'
      APP__INFRA__SPO_NODE__BLOCKFROST_ID: 'e2e-test-dummy-id'
    healthcheck: { test: ['CMD-SHELL', 'cat /var/run/indexer-standalone/running'], interval: 10s, timeout: 5s, retries: 20, start_period: 10s }
    depends_on: { node: { condition: service_healthy } }
  node:
    image: 'midnightntwrk/midnight-node:2.1.101'
    ports: ['127.0.0.1:9944:9944']
    # healthy only once block 1 exists; indexer 4.4.x exits if started at genesis
    healthcheck:
      test: ['CMD-SHELL', "curl -sf -H 'Content-Type: application/json' -d '{\"id\":1,\"jsonrpc\":\"2.0\",\"method\":\"chain_getHeader\",\"params\":[]}' http://localhost:9944 | grep -q '\"number\":\"0x[1-9a-f]'"]
      interval: 2s; timeout: 5s; retries: 30; start_period: 5s
    environment: { CFG_PRESET: 'dev', SIDECHAIN_BLOCK_BENEFICIARY: '04bcf7ad3be7a5c790460be82a713af570f22e0f801f6659ab8e84a52be6969e' }
```

Endpoints (network ID `undeployed`): node `http://127.0.0.1:9944` / `ws://127.0.0.1:9944`; indexer `http://127.0.0.1:8088/api/v4/graphql` / `ws://127.0.0.1:8088/api/v4/graphql/ws`; proof server `http://127.0.0.1:6300`. Address prefix `mn_addr_undeployed…`. Genesis wallet seed used by every official example: `0000…0001` (64 hex chars, "Alice"; local devnet only, pre-funded, not a secret). Proof-server params cache: mount `-v midnight-zk-params:/var/cache/midnight/zk-params` to avoid re-downloading from `https://srs.midnight.network/` (34 MB at startup for k 10–15).

Scripts (hello-world `package.json`):

```json
"compile": "compact compile contracts/hello-world.compact contracts/managed/hello-world",
"test": "NODE_OPTIONS='--experimental-vm-modules' vitest run",
"test:local": "MIDNIGHT_NETWORK=local yarn test",
"env:up": "docker compose up -d --wait",  "env:down": "docker compose down",
"proof:up": "docker compose up -d --wait proof-server",
"wait:dust": "vite-node scripts/wait-for-dust.ts",
"validate": "yarn env:up && yarn wait:dust && yarn test:local; status=$?; yarn env:down; exit $status"
```

Dependencies (all exact): `@midnightntwrk/midnight-js-contracts|-http-client-proof-provider|-indexer-public-data-provider|-level-private-state-provider|-node-zk-config-provider|-protocol|-types|-utils` 6.0.0, `@midnightntwrk/testkit-js` 6.0.0, `@midnightntwrk/wallet-sdk` 2.0.1, `pino ^9`, `pino-pretty ^13`, `rxjs ^7.8.2`, `ws ^8.23.1`, `axios ^1.15`, dev `vitest 4.1.11`, `vite-node 6.0.0`, `typescript 5.9.3`, `@types/node 22.20.1`; `resolutions: { effect: 3.22.6 }`. (`testkit-js` 6.0.0 pulls `testcontainers ^12.2.2` itself; the standalone repo also lists `testcontainers ^11.13.0` but its test does not use it.)

Provider wiring (`src/providers.ts`, Node side; VERIFIED file content):

```ts
import { type MidnightProviders } from '@midnightntwrk/midnight-js-types';
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';
import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { levelPrivateStateProvider } from '@midnightntwrk/midnight-js-level-private-state-provider';

const zkConfigProvider = new NodeZkConfigProvider<'issue' | 'revoke'>(zkConfigPath);
const providers: MidnightProviders<any> = {
  privateStateProvider: levelPrivateStateProvider({
    privateStateStoreName: `pe-${Date.now()}`,
    privateStoragePasswordProvider: () => '<test password>',
    accountId: wallet.getCoinPublicKey(),
  }),
  publicDataProvider: indexerPublicDataProvider(config.indexer, config.indexerWS),
  zkConfigProvider,
  proofProvider: httpClientProofProvider(config.proofServer, zkConfigProvider),
  walletProvider: wallet,
  midnightProvider: wallet, // testkit MidnightWalletProvider
  config: { networkId: 'undeployed', ttlSeconds: 3600 }, // Midnight.js >= 5: setNetworkId() is gone
};
```

Wallet (`src/wallet.ts`): `FluentWalletBuilder.forEnvironment(env).withDustOptions({ ledgerParams: LedgerParameters.initialParameters(), additionalFeeOverhead: 1_000n, feeBlocksMargin: 5 }).withSeed(hex).buildWithoutStarting()` then `MidnightWalletProvider.withWallet(logger, env, wallet, seeds, keystore)`; `await wallet.start(false)`; `syncWallet(wallet, 1_000, timeoutMs)` from `@midnightntwrk/testkit-js`. Never use `MidnightWalletProvider.build` on testkit < 6.0.0 (it logged the master seed; fixed in 6.0.0).

Test (`src/test/hw.test.ts`, the deploy/call/read-back pattern):

```ts
import { deployContract, submitCallTx } from '@midnightntwrk/midnight-js-contracts';
import {
  ContractState,
  type ContractAddress,
} from '@midnightntwrk/midnight-js-protocol/v9/compact-runtime';
globalThis.WebSocket = WebSocket; // from 'ws' (GraphQL subscriptions in Node)
const deployed = await deployContract(providers, {
  compiledContract: CompiledHelloWorldContract,
  privateStateId: 'AlicePrivateHWState',
  initialPrivateState: {},
});
const contractAddress: ContractAddress = deployed.deployTxData.public.contractAddress;
await submitCallTx(providers, {
  compiledContract: CompiledHelloWorldContract,
  contractAddress,
  privateStateId: 'AlicePrivateHWState',
  circuitId: 'storeMessage',
  args: ['Hello World!'],
});
const read = await providers.publicDataProvider.queryContractState(contractAddress);
const state = ledger(read!.contractState.deserialize({ v9: ContractState }).data); // era-tagged state since Midnight.js 5
```

Vitest config: `testTimeout: 10 * 60_000`, `hookTimeout: 15 * 60_000` (local), `sequence: { concurrent: false }` (tests share one wallet; never run suites in parallel). Troubleshooting from the docs page: `container ...-indexer-1 exited (1)` on first start -> rerun `env:up`; `Wallet.InsufficientFunds` -> run `wait:dust` first; `RPC-CORE: subscribeRuntimeVersion ... Normal Closure` is not an error.

For the repo: put this under `contracts/purchase-entitlement/` as `test/*.local.test.ts` excluded from the default `test` script (`vitest run --exclude '**/*.local.test.ts'`), with `test:local` = `MIDNIGHT_NETWORK=local vitest run test/*.local.test.ts`, mirroring midnight-examples' `test` / `test:sim` / `test:local` split. Put the compose file in `infra/midnight.compose.yml` (or the contract package) so it is never started by the DB/Redis compose.

---

## 7. Plan §7 feasibility against Compact 0.29 / ledger 9

Sources: `compact/standard-library/exports`, `compact/reference/ledger-adt`, `guides/security-best-practices`, `concepts/how-midnight-works/keeping-data-private`, `concepts/how-midnight-works/compact-limits` (all state "language 0.29.0 / compiler 0.37.0"), plus `midnight-examples/docs/compact-gotchas.md`.

| Plan assumption                                                            | Supported?                             | Evidence / exact primitive                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opaque commitment of (version, salt, holder secret, scope, entitlement id) | **Yes**                                | `persistentCommit<T>(value: T, rand: Bytes<32>): Bytes<32>` (SHA-256 based, stable across upgrades, hides input given random `rand`; result needs no `disclose()`). `persistentHash<T>(value: T): Bytes<32>` for identities/nullifiers (binding only, guessable inputs). Build `T` as a `struct` or `Vector<n, Bytes<32>>`; use `pad(32, "veil:…")` domain separators. Never store `transientHash/transientCommit` (Field, may change between compiler versions).                                                                                                                                                                                                                                                                                                                                 |
| `Bytes<32>` keys, `Set`/`Map`/`MerkleTree` ledger ADTs                     | **Yes**                                | `Set<T>`: insert/remove/member/size/isEmpty, iterable from TS. `Map<K,V>`: insert/insertDefault/lookup/member/remove/size. `MerkleTree<n,T>` and `HistoricMerkleTree<n,T>` (2 <= n <= 32): insert/insertHash/insertIndexDefault/checkRoot/isFull; TS-only `findPathForLeaf` (O(n)), `pathForLeaf(index, leaf)`, `root()`. Single ledger cell max 32 KiB serialized; collections are unbounded but every entry is public.                                                                                                                                                                                                                                                                                                                                                                          |
| Issuer authorization ("only the issuer can issue/revoke")                  | **Yes, but not via `ownPublicKey()`**  | Documented pattern: `witness secretKey(): Bytes<32>`, `owner = disclose(persistentHash<Vector<2,Bytes<32>>>([pad(32,"app:owner"), sk]))`, gate with `assert(derivePublicKey(secretKey()) == owner, "not owner")`. **`ownPublicKey()` is a prover-controlled witness and is explicitly declared unsafe for authentication** ("compares two prover-controlled values and is bypassable"). `kernel.caller()` exists (0.35+) but is only meaningful for contract-to-contract calls; a top-level user call records `none` off-chain and fails on chain in common cases. Verified today in simulation: `not issuer` rejects an attacker private state.                                                                                                                                                  |
| Key rotation for issuer                                                    | **Yes**                                | `rotateOwner(newOwner)` pattern in security guide; no on-chain recovery exists, so design rotation before deploy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Revocation                                                                 | **Yes (public)**                       | Either a `Set<Bytes<32>> revoked` keyed by a _revocation handle_ (hash, not the commitment, to limit linkability), or `MerkleTree.insertIndexDefault(index)` to blank a leaf. Any `Set`/`Map` key or value is public; only `MerkleTree.insert` hides its argument.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Nullifier / anti-replay                                                    | **Yes**                                | `nullifier = persistentHash<Vector<3,Bytes<32>>>([pad(32,"app:nul"), roundOrChallenge, sk])`; `assert(!spent.member(disclose(nul)))`; `spent.insert(disclose(nul))`. Domain separator must differ from the commitment's. Nullifier sets grow forever: scope per epoch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Fresh challenge / verifier binding                                         | **Yes, as circuit arguments**          | Circuit args are private by default; a challenge or verifier id passed as `Bytes<32>` can be folded into the nullifier/hash and only its hash disclosed. There is no built-in "intended verifier" notion; it is just data you bind. Deadlines: `blockTimeLt/Lte/Gt/Gte(Uint<64>)` (seconds; block granularity; cannot be used in constructors).                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Anonymous set membership (hide which entitlement)                          | **Yes**                                | `HistoricMerkleTree<10, Bytes<32>>` + `MerkleTreePath<10, Bytes<32>>` arg + `assert(members.checkRoot(disclose(merkleTreePathRoot<10,Bytes<32>>(path))))` **and the mandatory binding assert** `assert(path.leaf == derivePublicKey(secretKey()), "path not bound to caller")`. Anonymity set = tree size; tiny trees give no privacy.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **"Prefer local proof verification if supported"**                         | **NOT supported as a product feature** | Proofs are verified by the network when the transaction is included; Midnight.js only exposes proving (`/check`, `/prove` on the proof server) and submission. There is no documented verifier-side API for a merchant backend to verify a standalone Midnight proof off-chain. (`/check` runs a preimage against its circuit _without_ producing a proof and needs the private witnesses, so it is not a verification of a proof someone else made.) Therefore `proveEntitlement` is a **state-changing transaction** (nullifier insert) paid in DUST, with public metadata: contract address, circuit name (`entryPoint` is indexed), ledger-op arguments, timing. Plan §7 paragraph 3 ("if arbitrary off-chain proofs are not supported… implement a transaction/circuit-based flow") applies. |
| Verify a proof/attestation from outside the chain inside the circuit       | **Partial**                            | Foreign ZK proofs (Groth16 etc.): **no** (no pairings). Signatures: **yes** — `jubjubSchnorrVerify<N>(msg: Vector<N,Field>, sig, pk: JubjubPoint)` and `secp256k1EcdsaVerify`; runtime side `jubjubSchnorrSign`, `jubjubSchnorrVerifyingKey`, `sampleJubjubSchnorrSk` in `@midnight-ntwrk/compact-runtime`. This is the documented way to let an **issuer sign an attestation off-chain** that the buyer later proves against (zk-loan tutorial), which fits plan §7's issuer model and reduces issuer transaction load.                                                                                                                                                                                                                                                                          |
| "No order IDs, emails, amounts on public ledger"                           | **Achievable, must be tested**         | Only hashes/commitments are inserted; verify with a ledger walk (`assertNotInPublicState` from `midnight-examples/packages/sim/src/privacy.ts`) because "compiling and passing tests prove nothing about privacy" (compact-gotchas). Circuit return values are not published (only a randomized commitment to I/O).                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Private state storage                                                      | **Yes**                                | `levelPrivateStateProvider` (LevelDB on disk / IndexedDB in browser, AES-256-GCM, password rules: >= 16 chars, 3 of 4 classes, no runs). Private state is per device/browser profile, not per wallet: loss = loss of the holder secret unless the app provides recovery.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Compact limits to remember                                                 | —                                      | No `/` or `%` (use a witness + two asserts), no floats (minor units + basis points), no dates (Unix seconds `Uint<64>`), no encryption in-circuit, no recursion, `Opaque<'string'>` cannot be hashed, narrowing casts fail at runtime, `a - b` aborts on underflow.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

**Flags for the plan**

1. §7 "Prefer local proof verification": not available; rewrite as transaction-based verification with nullifier + explicit cost/metadata notes (already allowed by §7's fallback clause).
2. §7 and §2 silently assume `@midnight-ntwrk/*` for everything: Midnight.js 6 is `@midnightntwrk/*`. The `midnight` workspace package must depend on `@midnightntwrk/midnight-js-*@6.0.0`, `@midnightntwrk/wallet-sdk@2.0.1`, `@midnightntwrk/dapp-connector-api@4.1.0`, and `@midnight-ntwrk/compact-runtime@0.22.0`.
3. §14 `guides/node-server-wallet` is a ledger-8 page; the issuer-service wallet must follow `example-hello-world/src/wallet.ts` (testkit `FluentWalletBuilder`) or the Wallet SDK 2 docs, not that page's code.
4. The toolchain-0.37.0 release notes warn that a recompile can change verifier keys (9 of 52 in the Midnight.js repo). Deploy with a **maintenance authority** so keys can be replaced (`submitRemoveVerifierKeyTx` / `submitInsertVerifierKeyTx`); record toolchain version and `contract-manifest.json` hashes with every deployment (plan §7 already asks for this).
5. Public test network: `preview` is the only Midnight-hosted, token-free one (`https://rpc.preview.midnight.network`, `https://indexer.preview.midnight.network/api/v4/graphql`, faucet `https://faucet.preview.midnight.network/`). `preprod` and `mainnet` need a Blockfrost project token (`?project_id=`). Plan §7's "Preprod" step therefore needs a Blockfrost account; recommend Preview first.

---

## 8. DApp Connector / Lace / Next.js notes

- DApp Connector API: `@midnightntwrk/dapp-connector-api@4.1.0` (released 2026-11-05; backwards-compatible minor over 4.0.1; moves scope, adds `scheme` on `signData`, `InsufficientFunds` error, `./globals` types, fixes `moduleResolution: NodeNext` type resolution). Wallets inject under `window.midnight.<random UUID>`; discover with `Object.values(window.midnight)` and filter `apiVersion` major === 4, identify Lace by `rdns === 'io.lace.wallet'`. Never hardcode `window.midnight.mnLace`. `connect('undeployed' | 'preview' | 'preprod' | 'mainnet')` must be called synchronously in the click handler (popup rules). Then `getUnshieldedAddress()`, `getShieldedAddresses()`, `getConnectionStatus()`, `getConfiguration()` (indexer URIs; `proverServerUri` is deprecated in favour of `getProvingProvider()`), `balanceUnsealedTransaction(hex)`, `submitTransaction(hex)`, `getProvingProvider(keyMaterialProvider)`.
- Lace: Chrome Web Store shows Lace 2.5.1 (2026-11-06) "support for Midnight ledger v9 while retaining v8"; GitHub release 2.5.2 (2026-11-23) adds on-device proving selection for newer contracts (VERIFIED from release notes; which `apiVersion` 2.5.x reports is UNVERIFIED, docs' browser guide was written against 4.0.1 and Lace 2.4.3). Lace needs a **local proof server at `http://localhost:6300`** (only option in its settings) unless the user picks another provider; `getProvingProvider` exists since Lace 2.1.0; `hintUsage` and `getTxHistory` are unimplemented on 2.4.2. Headless/CI testing with Lace is impossible (manual approval); use testkit wallets for CI and treat Lace as the manual E2E path.
- Browser bundling (from `midnight-examples/examples/hello-world/ui/vite.config.ts`, Vite 6.4.5): plugins `vite-plugin-wasm` + `vite-plugin-top-level-await` (ledger-v9 / onchain-runtime-v4 ship WASM with top-level await), `vite-plugin-node-polyfills` for `buffer, process, util, crypto, stream` with `globals: { Buffer: true, process: true }`, `optimizeDeps.exclude: ['@midnightntwrk/ledger-v9', '@midnightntwrk/onchain-runtime-v4', '@midnightntwrk/midnight-js-protocol']`, `build.target: 'esnext'`. The `keys/`, `zkir/` **and `compiler/`** folders must be served over HTTP from the page origin for `FetchZkConfigProvider` (Midnight.js 5+ verifies artifacts against `contract-manifest.json`; a host that returns 403 for missing files breaks it in 6.0.0). Browser proof provider: `dappConnectorProofProvider(api, zkConfigProvider, CostModel.initialCostModel())` with fallback `httpClientProofProvider('http://localhost:6300', zkConfigProvider)`.
- **Next.js specifically**: the official Next.js guide (`guides/nextjs-wallet-connect`) covers only wallet connect (`"use client"` component, no SSR access to `window`). For deploy/call it says "the guide uses Vite, so carry its bundler settings over to Next.js and run the code on the client". There is **no official Next.js/webpack/Turbopack recipe for the WASM + top-level-await packages**; this is UNVERIFIED risk. Mitigation consistent with plan §7 ("isolate a small client-only wallet UI if WASM bundling fails"): keep `@midnightntwrk/midnight-js-*` and ledger WASM out of the Next.js bundle for M0–M4; in M5 either (i) load the Midnight client code only via `next/dynamic` with `ssr: false` inside `apps/web` and test webpack `asyncWebAssembly` + a Buffer/process polyfill, or (ii) ship the wallet/claim UI as a separate Vite app generated from `midnight-examples` templates (`npm run new:ui`). Decide in the M5 spike, not now.
- Private state in the browser lives in IndexedDB per browser profile (not in the wallet).

---

## 9. Suggested concrete M0 deliverable for the Compact hello-world (for the next agent)

1. `compact update 0.37.0` (make default) and record `compact compile --version` in the ADR.
2. `contracts/purchase-entitlement/` with: `src/purchase-entitlement.compact` (section 5 contract, labelled M0 placeholder), `src/witnesses.ts`, `src/index.ts` (section 3), `test/purchase-entitlement.sim.test.ts` (section 5), scripts `compile`, `compile:fast`, `build`, `typecheck`, `lint`, `test`, `test:local`, `env:up`, `env:down`, `wait:dust`; `.gitignore` entry `src/managed/`.
3. `pnpm --filter @veilcommerce/contracts-purchase-entitlement test` must pass without Docker (acceptance evidence: this already passes in `/tmp/midnight-ref/spike` with identical files).
4. Optional M0 gate per plan §8 ("real local Compact test runs"): copy section 6 compose + harness, run `pnpm env:up && pnpm wait:dust && pnpm test:local && pnpm env:down` once on this machine and paste the output into the ADR. Budget: ~1.5–2 GB RAM for three containers (UNVERIFIED), several minutes.
5. `packages/midnight/` exports only config/env schema in M0 (`MIDNIGHT_NETWORK_ID` default `undeployed`, never `mainnet`; endpoints from section 6; Preview endpoints from section 7 flag 5).

## Root changes requested (not done by this spike)

- Root `package.json` `pnpm.overrides`: `"@midnightntwrk/ledger-v9": "1.0.2", "@midnightntwrk/onchain-runtime-v4": "4.0.2", "@midnightntwrk/zkir-v3": "3.2.1", "@midnightntwrk/wallet-sdk": "2.0.1"` (one copy of each WASM package; the examples pin these). _Status (M0 verification round): the first two are in `pnpm-workspace.yaml` `overrides`; `zkir-v3` and `wallet-sdk` are added when M5 introduces packages that depend on them._
- `.gitignore`: `**/managed/`, `midnight-level-db/`, `.wallet-state/`, `.env.preview`, `.env.preprod`.
- `.env.example`: `MIDNIGHT_NETWORK_ID=undeployed`, `MIDNIGHT_NODE_URL=http://127.0.0.1:9944`, `MIDNIGHT_INDEXER_URL=http://127.0.0.1:8088/api/v4/graphql`, `MIDNIGHT_INDEXER_WS_URL=ws://127.0.0.1:8088/api/v4/graphql/ws`, `MIDNIGHT_PROOF_SERVER_URL=http://127.0.0.1:6300`, `MIDNIGHT_CONTRACT_ADDRESS=`, `ISSUER_SECRET_REF=` (placeholders only), `BLOCKFROST_PROJECT_ID=` (only for preprod/mainnet).

## Primary sources consulted (all fetched 2026-12-10)

- https://docs.midnight.network/getting-started/installation
- https://docs.midnight.network/getting-started/hello-world
- https://docs.midnight.network/relnotes/support-matrix
- https://docs.midnight.network/relnotes/ledger-9
- https://docs.midnight.network/relnotes/midnight-js/midnight-js-6-0-0
- https://docs.midnight.network/relnotes/compact/toolchain-0.37.0
- https://docs.midnight.network/relnotes/compact-features-by-ledger
- https://docs.midnight.network/relnotes/dapp-connector-api/dapp-connector-api-4-1-0
- https://docs.midnight.network/guides/compact-javascript-runtime
- https://docs.midnight.network/guides/private-state-witnesses
- https://docs.midnight.network/guides/security-best-practices
- https://docs.midnight.network/guides/local-proving
- https://docs.midnight.network/guides/run-proof-server
- https://docs.midnight.network/guides/networks-and-environments
- https://docs.midnight.network/guides/browser-dapp (ledger-8 page, bundler notes only)
- https://docs.midnight.network/guides/nextjs-wallet-connect
- https://docs.midnight.network/guides/node-server-wallet (ledger-8 page)
- https://docs.midnight.network/compact/reference/ledger-adt
- https://docs.midnight.network/compact/standard-library/exports
- https://docs.midnight.network/concepts/how-midnight-works/compact-limits
- https://docs.midnight.network/concepts/how-midnight-works/keeping-data-private
- https://docs.midnight.network/how-to/fix-version-mismatches
- https://docs.midnight.network/sdks/community/wallets/community-wallets-reference
- https://github.com/midnightntwrk/example-hello-world (commit 053b0b7)
- https://github.com/midnightntwrk/midnight-examples (commit 0bccfc8; `toolchain.json`, `AGENTS.md`, `docs/compact-gotchas.md`, `packages/sim`, `examples/private-bid`, `examples/hello-world/ui/vite.config.ts`)
- https://github.com/midnightntwrk/midnight-js (commit 17ba88c), https://github.com/midnightntwrk/midnight-dapp-connector-api (commit 7dfad9c)
- https://github.com/input-output-hk/lace/releases (2.5.1, 2.5.2)
- `npm view` on 2026-12-10 for every package named above; `compact compile +0.37.0 --version/--language-version/--runtime-version/--ledger-version`; local compile + Vitest run in `/tmp/midnight-ref/spike`.
