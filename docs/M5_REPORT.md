# M5 report: Midnight purchase-entitlement contract, issuer, issuance and revocation

Date: 2026-12-17. Plan reference: `docs/BUILD_MVP_PLAN.md` §8 (M5 scope and gate), §13 (a report
is required at milestone close). The implementation contract is `docs/M5_DESIGN.md`; it extends
`docs/M4_DESIGN.md` (entitlements, outbox, delivery). No new ADR was needed — ADR-0005 (optional
Midnight wallet, issuer-attested proofs) and ADR-0008 (toolchain pinning) already covered the
relevant design decisions.

**M5 acceptance gate (plan §8): issuer, commitments, wallet connect, claim/prove/revoke, and a
test-network deployment.** This milestone is reported **partial**, not complete: the contract,
issuer, worker and API issuance/revocation path is built and verified end to end against a real
in-process contract simulation; wallet connect, `proveEntitlement` from a real caller, and any
test-network deployment are not done (§6). Calling this "done" would misstate what was actually
shipped, so it is not — `apps/web/lib/milestones.ts` marks M5 `in-progress`, not `done`.

Legend: **VERIFIED** = run on the development machine with the stated result. **OWNER-BLOCKED** =
real engineering that cannot be exercised live in this environment, carried forward unchanged.
**DEFERRED** = a deliberate scope decision for this milestone, not a blocker — see `docs/M5_DESIGN.md`
§1 and §7 for the reasoning. Counts are copied from the tool output of the run named in each row.

## 1. What M5 delivered

| Area                           | State at M5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contract                       | `contracts/purchase-entitlement/src/purchase-entitlement.compact` rewritten from `Set<Bytes<32>>` to `HistoricMerkleTree<16, Bytes<32>>` membership, so `proveEntitlement` discloses a tree root rather than which leaf is being proven. Circuits: `deriveIssuerPk`, `entitlementCommitment`, `revocationHandle`, `challengeNullifier`, `rotateIssuer`, `issue`, `revoke`, `proveEntitlement`. Verified against the real pinned Compact compiler 0.37.0. A real soundness bug class (missing `assert(path.leaf == c)`, independently matching a Midnight forum report) was found and fixed during this work, not left for review to catch. |
| Simulation backend             | `packages/midnight/src/simulation.ts` (`PurchaseEntitlementSimulation`) runs the real compiled contract through `@midnight-ntwrk/compact-runtime`, entirely in-process — no proof server, node or indexer. `issue`/`revoke`/`rotateIssuer`/`findByCommitment` all call the contract's real circuits, not a reimplementation of its logic.                                                                                                                                                                                                                                                                                                  |
| Issuer (`apps/privacy-issuer`) | `MidnightSimulationSigner` implements the pre-existing `IssuerSigner` port against one simulation instance per boot. `secret-resolver.ts` resolves only `local-dev://<name>` to real (deliberately insecure, deterministic) key material; every other `ISSUER_SECRET_REF` scheme stays `not_configured` via the now-generalised `NotConfiguredSigner`/`IssuerNotConfiguredError` (carries a `reason`, maps to `503 UPSTREAM_UNAVAILABLE`, not the stale `501 NOT_IMPLEMENTED`). `/v1/issue`, `/v1/revoke`, `/v1/commitments/:commitment` are real routes now, not stubs.                                                                   |
| Database                       | `packages/db/src/repositories/privacy-credentials.ts` (`privacyCredentialsRepository`): `createForEntitlement`/`claimForEntitlement` (idempotent insert + outbox enqueue, same pattern as M4's `fulfillOrder`), `markIssuing`/`markActive`/`markIssueFailed`/`markRevoked`, every write's `WHERE` clause naming the legal source status(es) from `CREDENTIAL_TRANSITIONS`, never read-then-write. No new migration — `privacy_credentials` existed with full RLS since an earlier milestone as forward scaffolding.                                                                                                                        |
| Worker                         | `apps/worker/src/issuer-client.ts` (`IssuerClient`, HTTP client for `apps/privacy-issuer`). `apps/worker/src/jobs/credential-issuance.ts` gained real `processIssueCredential`/`processRevokeCredential`, both reconciling via `findByCommitment` before any resubmit — `'unknown'` is a hard failure, never guessed past. `apps/worker/src/index.ts`'s `credential-issuance` queue now dispatches real work instead of acknowledging without side effects.                                                                                                                                                                                |
| API                            | `POST /public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-claim` (`apps/api/src/routes/v1/credentials.ts`) — nested under the order path so the order id remains the capability (`docs/M3_DESIGN.md` §10 deviation 7's convention, reused). Idempotent: claiming twice returns the identical row and queues no second job. `PrivacyCredentialDto` added to `@veilcommerce/shared`. Documented in `apps/api/routes.md`'s new M5 section.                                                                                                                                                                            |
| Environment                    | `PRIVACY_ISSUER_URL` added to `packages/config`'s server schema (default `http://127.0.0.1:4100`, matching `PRIVACY_ISSUER_PORT`) so `apps/worker` can reach `apps/privacy-issuer`. `.env.example` updated to match.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Threat model                   | `docs/THREAT_MODEL.md`: T7 (issuer key compromise), T9 (PII/linkable data on chain) and T11 (credential-claim hijack) updated from design-stage rows to **M5 (implemented, local-only)** rows describing what is actually built and what is not (T11 in particular: the actual design has no separate claim token at all — the order id is the capability, a deliberate departure from the row's original sketch).                                                                                                                                                                                                                         |

Not in M5, deliberately (`docs/M5_DESIGN.md` §1, restated here): any Midnight devnet/Preview-network
deployment (host memory pressure; no transaction from this codebase has ever reached a real
Midnight network); the buyer-facing browser wallet/commitment UI and the
`/credentials/challenge`+`/credentials/verify` routes (blocked on the same WASM-bundling problem
`packages/payments-hushh` needed a dedicated Vite island to solve, not attempted this milestone);
`proveEntitlement` from any real caller; any secret backend other than `local-dev://`; holder
binding on the claim route (it currently accepts any syntactically valid commitment, not a proven
possession of one).

## 2. Design deviations

Every departure from the earliest drafts of `docs/M5_DESIGN.md` was caught and corrected before
or immediately after the corresponding code was written:

- An early simulation test assumed `revoke()` should fail for a commitment that was never issued.
  The real contract's `revoke()` only checks `revokedHandles`, not tree membership — the issuer is
  a trusted party in this design, so revocation does not re-verify an issuance that already
  happened under the issuer's own signature. Corrected to assert the actual, intended behaviour
  once the test failure surfaced it; not a contract bug.
- `secret-resolver.ts`'s first draft used `match[2]` directly inside an `if` guard, which TypeScript
  could not narrow under `noUncheckedIndexedAccess`. Fixed by extracting `const name = match?.[2]`
  and checking `name !== undefined` before use — caught by `tsc`, not by review.
- A placeholder `attemptsPlusOne(): never { throw ... }` dead end in
  `privacy-credentials.ts` and an inline no-op `entitlementsRepository.revokeForOrderItems(...)`
  call plus a dynamic `await import('@veilcommerce/db')` in the API integration test's first draft
  were both self-caught and replaced (with the correct drizzle `sql` increment, and a direct
  `scope.tx.update(entitlements)` call respectively) before any test ever ran against them.

One deviation was caught only by the real integration test, not by inspection — the single
genuine logic bug found this milestone:

- **`processIssueCredential`'s reconciliation branch called `markActive` directly on a row still
  in `issue_failed` status.** `markActive`'s `WHERE status = 'issuing'` guard silently matched zero
  rows, so the crash-recovery test (issue for real, force the row back to `issue_failed` via the
  only legal path, then re-run the processor) failed with `expected 'issue_failed' to be 'active'`.
  Fixed by inserting a conditional `markIssuing` call immediately before `markActive` whenever the
  credential was `issue_failed`, replaying the legal `issue_failed -> issuing -> active` path. Caught
  by the test the gate itself (§3) required, not by code review — the kind of bug a guarded-WHERE
  discipline is designed to surface loudly (a silent zero-row update) rather than hide.

One tooling-only fix, not a logic bug: `apps/worker/src/jobs/credential-issuance.integration.test.ts`
first typed a variable as `FastifyInstance` imported from `fastify` (a package `apps/worker` has no
direct dependency on). Fixed by typing it as `Awaited<ReturnType<typeof buildIssuerApp>>` instead,
avoiding a new dependency. A second tooling fix: `apps/worker/src/issuer-client.test.ts` referenced
the DOM-only `HeadersInit` type, unavailable in a package with no `dom` lib; fixed with a local
`FakeRequestInit` interface instead of widening the package's `tsconfig` libs for one test file.

A build-time deviation found only by the full-repo verification pass in §4, after all package-level
checks had already passed: `apps/privacy-issuer` transitively imports `@midnight-ntwrk/compact-runtime`
and `@midnightntwrk/midnight-js-protocol` (through `@veilcommerce/midnight` and
`@veilcommerce/contracts-purchase-entitlement`) but had never declared them as direct dependencies.
`scripts/bundle-node-app.mjs`'s externals checker — which exists exactly to catch "this would not
resolve from `dist/` at runtime" — refused the build. Fixed by adding both packages to
`apps/privacy-issuer/package.json` at the exact versions the workspace libraries already use
(`0.22.0` / `6.0.0`); `pnpm install` needed no lockfile resolution change since both versions were
already resolved elsewhere in the workspace.

Two pre-existing assertions went stale as a direct result of this milestone's own status changes,
caught by the e2e run in §4.1, not by inspection: `apps/web/lib/milestones.test.ts` and
`apps/web/e2e/smoke.spec.ts` both still asserted M5 as `'planned'` on the landing roadmap after
`apps/web/lib/milestones.ts`'s own status was updated to `'in-progress'` to reflect this
milestone's real (partial) completion. Both were corrected in place (the unit test's gap-ordering
check was generalised to handle an optional in-progress entry between the done and planned runs;
the e2e assertion now expects `'in progress'` for Midnight privacy and adds an explicit `'planned'`
check for Pilot hardening) rather than left pointing at a status this milestone had just made
false.

## 3. Acceptance gate evidence

The gate is asserted at the same layered-integration-test discipline every prior milestone used,
against a real Postgres and a real (in-process, simulation-backed) issuer instance, not mocks:

- **`packages/midnight/src/simulation.test.ts`** (8 tests) — absent/issued/revoked state
  transitions, double-revocation rejected, `rotateIssuer` changing signing authority (the old key
  then fails with `"not issuer"`), two independent `PurchaseEntitlementSimulation.deploy()` calls
  never sharing state.
- **`contracts/purchase-entitlement/test/purchase-entitlement.sim.test.ts`** (28 tests, carried
  from a prior window, re-verified clean this milestone) — the contract's own circuit-level
  correctness, including the soundness-fix assertion.
- **`apps/privacy-issuer/src/midnight-simulation-signer.test.ts`** (6 tests) — `describe()` shape,
  absent -> issued -> revoked transitions through `findByCommitment`, receipt naming (contains the
  issuance/credential id, never the raw commitment — the actual privacy property this layer owes),
  two signers from the same secret running independent ledgers.
- **`apps/privacy-issuer/src/app.test.ts`** (12 tests) — a real issue -> lookup -> revoke -> lookup
  round trip through HTTP against `MidnightSimulationSigner`; a malformed commitment answering
  `400`; `503 UPSTREAM_UNAVAILABLE` with a message naming the missing secret-backend integration for
  an unsupported `ISSUER_SECRET_REF` scheme, across issue/revoke/lookup; 401 still enforced.
- **`apps/worker/src/jobs/credential-issuance.integration.test.ts`** (6 tests) — fresh issuance
  `unclaimed -> active` against a real HTTP-reachable issuer instance (`issuerApp.listen()` on a real
  loopback port); retry-after-success is a safe no-op; **the crash-recovery test that found the real
  bug in §2** — issue for real, force the row back to `issue_failed` via the only legal transition
  path, re-run the processor, and assert it reconciles to `active` WITHOUT a second `issue()` call;
  revoke `active -> revoked` with a real revoke receipt; retry-after-revoke no-op; refusing to revoke
  a non-`active` credential.
- **`apps/api/src/credentials.integration.test.ts`** (5 tests) — claiming a credential for a real
  `active` entitlement (seeded through a real product/order/webhook-settlement flow, not a
  synthetic row) enqueues exactly one `issue_credential` outbox job; claiming twice, even with a
  different commitment the second time, returns the identical row and queues no second job; a
  cross-order entitlement id answers `404`; a revoked entitlement answers `404`; a malformed
  commitment answers `400` and writes nothing.

Together these are the gate's evidence for the issuance/revocation half this milestone actually
built. There is no gate evidence for wallet connect, claim/prove from a real caller, or a
test-network deployment, because none of those were built (§6).

## 4. Verification

Infrastructure: `docker compose -f infra/docker-compose.yml` postgres/redis healthy on 127.0.0.1.
**No test suite was pointed at the Neon database.**

| Command                                             | Result                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm turbo run typecheck lint build --force`       | VERIFIED: 45/45 tasks (one real build failure found and fixed, §2's externals-checker deviation — re-ran clean after the fix)                                                                                                                                                                                                                                                       |
| `pnpm turbo run test --concurrency=1`               | VERIFIED: 28/28 tasks, **1,369 tests passed, 8 skipped** (the skips are the MinIO suite, unchanged since M2): shared 146, config 68, contracts-purchase-entitlement 31, midnight 21 (new: 8 simulation + 13 prior), payments 21, storage 153, ui 49, email 9, db 56, commerce 21, privacy-issuer 34 (new: +15), payments-hushh 214, api 196 (new: +5), worker 39 (new: +9), web 311 |
| `pnpm format:check`                                 | VERIFIED after one `prettier --write` pass over this milestone's own files (13 files needed it — new/edited source, tests and docs, none pre-existing) — then "All matched files use Prettier code style!"                                                                                                                                                                          |
| `pnpm test:e2e` (Playwright, `apps/web` dev server) | See §4.1                                                                                                                                                                                                                                                                                                                                                                            |
| Secrets grep over every file this milestone touched | VERIFIED: no match for a private key marker, a real connection string, or an `sk-`/`AKIA`-shaped token — the only hits were the project's own well-known local-dev Postgres placeholder (`postgres://veilcommerce:veilcommerce@localhost...`) and test-fixture `postgres://u:p@localhost...` strings, same as every prior milestone's grep                                          |

### 4.1 Playwright e2e

VERIFIED: **17/17 passed** with `workers: 1` (`pnpm --filter @veilcommerce/web exec playwright
test --workers=1`). A default-parallelism run (`pnpm test:e2e`, Playwright's own worker-count
heuristic) showed 2 failures — `m2-tenancy.spec.ts` and `m3-checkout.spec.ts`, both UI-interaction
timeouts (`toHaveURL` never resolving within 5s) — that reproduced as clean passes both in
isolation and in the full suite under `--workers=1`; see §5.2 for the same class of finding M4's
report (§5.1) already documented for this test suite under parallel load. A third failure in the
first default-parallelism run, `smoke.spec.ts`'s roadmap assertion, was a genuinely stale test
expectation (§2) and is fixed in the committed code, not a flake — it has since passed in every
rerun, parallel or not.

## 5. Problems found and fixed during M5

### 5.1 A real contract soundness gap, caught before any test ran against it

While evolving the M0 spike contract to `HistoricMerkleTree` membership, an early draft of
`proveEntitlement` recomputed the Merkle root from a witness-supplied path and checked it with
`checkRoot`, but never asserted that the path's own leaf equalled the commitment the caller just
derived from their own witnesses. `merkleTreePathRoot` only proves "this path is consistent with
some past root" — it does not by itself prove whose opening it is. Omitting the assert would let
any caller replay another holder's real, publicly reconstructible path while supplying unrelated
scope/entitlementId/holder witnesses, decoupling "I hold an opening" from "that opening is a tree
member." This was independently confirmed to match a real Midnight forum report of the identical
pitfall (forum.midnight.network topic 1282, Aug 2026) before the fix (`assert(path.leaf == c)`)
was added. This is a security-relevant finding in contract logic, not a typo — recorded here
because `docs/M5_DESIGN.md` §2 documents the fix as load-bearing, not defensive style.

### 5.2 A real worker logic bug, caught by the integration test designed to catch it

See §2's "caught only by the real integration test" deviation (`markActive`'s `WHERE status =
'issuing'` guard silently rejecting an update on a still-`issue_failed` row during crash
recovery). This is the one genuine production-code correctness bug found during this milestone's
implementation, review and integration-test-writing passes — found by running the test the gate
itself required, not by inspection, which is the whole point of writing that test before
declaring the gate met.

### 5.3 Playwright flakes under default parallelism (environment, not code — same class as M4 §5.1)

A default-parallelism `pnpm test:e2e` run showed `m2-tenancy.spec.ts` and `m3-checkout.spec.ts`
failing on UI-interaction timeouts (a form submission's resulting `toHaveURL` never resolving
within 5 seconds). Both reproduced as clean passes in isolation and in a full `--workers=1` rerun
(§4.1) — the same "real test, wrong environment assumption under contention" class M4's report
§5.1 already documented for this suite (there, a leftover background worker process; here, browser
contention under Playwright's own default worker-count heuristic on this machine). No production
code change was needed. Recorded, as M4's report recorded its own instance, because quietly
re-running past a flake without characterizing it would hide a real signal if this class of
failure ever starts happening under `--workers=1` too.

### 5.4 A build-only gap invisible to any package-level check

See §2's externals-checker deviation. `apps/privacy-issuer`'s own `pnpm typecheck`/`pnpm lint`/
`pnpm test` all passed throughout this milestone's work on that package — the missing direct
dependency declaration was invisible until the full-repo `pnpm turbo run ... build` pass ran
`scripts/bundle-node-app.mjs`, which exists specifically to catch "this import would not resolve
from `dist/` at runtime." A reminder, same as M4 §5.2's note about `ReadableStream`, that a
package's own local checks are not sufficient evidence a monorepo-wide build is clean.

No other production correctness bug (as opposed to a tooling/typecheck/build-config issue) was
found in the M5 contract, simulation, issuer, worker or API code during this milestone's
implementation, review, integration-test-writing or full-repo verification passes.

### 5.5 A local test run silently broke the proving keys (found 2026-12-19 on a fresh devnet)

`contracts:test` runs `compile.mjs --skip-zk`, which regenerates `compiler/contract-manifest.json`
without any `keys/` entries while the key files stay on disk. The Midnight.js ZK provider then
refuses every key it finds (`ZkArtifactIntegrityError: ZK artifact manifest has no entry for
"keys/rotateIssuer.verifier"`), so deploy and the chain integration test both failed. The earlier
devnet runs passed only because they happened before a local `pnpm test` overwrote the manifest.
Fix: `compile.mjs` now upgrades a `--skip-zk` request to a full compile when `keys/` already exists,
so the manifest keeps certifying them. Fresh CI checkouts have no keys and keep the fast path. The
regenerated manifest hashes to the value recorded in the deploy manifest (`87624317…`), and the
chain integration test then passed 4/4.

## 6. Deployment state

Unchanged from M4 in topology, and **not yet exercised against the live deployment**: every
`*.vercel.app` host still times out at TCP connect from this network (the M1-M4 open item, now a
fifth milestone old). M5's gate evidence in §3 rests on local suites against a real Postgres, the in-process contract
simulation, and (added 2026-12-19) a local `undeployed` devnet with the real node, indexer and proof
server. Nothing has run on a public Midnight network yet.

| Step                                                                   | State                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local devnet deployment (`undeployed`)                                 | **DONE 2026-12-19** — fresh devnet; `docs/deployments/purchase-entitlement.undeployed.json` (contract `4d0c6d3e…a469`, deploy block 15); `MIDNIGHT_INTEGRATION=1` chain test 4/4 (deploy, issue, holder proof, revoke)                                 |
| Full lifecycle on devnet (claim, issue, prove, verify, replay, revoke) | **DONE 2026-12-22** — `apps/worker/src/jobs/credential-lifecycle.devnet.integration.test.ts`, 5/5 against the real node, indexer and proof server; the issuer's chain signer runs in-process with the genesis wallet via `devnet-genesis://undeployed` |
| Preview-network deployment                                             | **NOT DONE** — the Preview faucet is behind a Cloudflare Turnstile captcha, so it needs a human; needs a funded `MIDNIGHT_WALLET_SEED`                                                                                                                 |
| Any transaction submitted to a real Midnight network                   | **NOT DONE** — everything so far ran on the local devnet, nothing on Preview or any public network                                                                                                                                                     |
| Migrations 0007/0008 applied to Neon                                   | **NOT DONE** — carried forward from M3/M4, owner step, needs the direct endpoint (RUNBOOK §10.2)                                                                                                                                                       |
| M5 gate on the live deployment                                         | **NOT DONE** — no live deployment reaches Fastify at all yet (carried forward)                                                                                                                                                                         |
| A real secret backend for `ISSUER_SECRET_REF`                          | **NOT DONE** — owner/infra step; every scheme but `local-dev://` stays `not_configured`                                                                                                                                                                |

## 7. Open items for M6 (and for whichever milestone finishes M5's deferred scope)

Carried forward, still open (unchanged by M5, not in M5's scope):

1. Every `*.vercel.app` host times out at TCP connect from this network — still open, now a fifth
   milestone old.
2. Rotate the Neon owner password (pasted into a chat on 2026-12-12; RUNBOOK §10.2) — still
   outstanding.
3. Provide real sandbox credentials/wallets/RPC access for `request-network`, `onchain-watcher`,
   `hushh` (payments) and `EMAIL_API_KEY` (email) — all still OWNER-BLOCKED.
4. ~~Keep `.env`/`.env.example` in sync going forward~~ — **CLOSED 2026-12-23**:
   `packages/config/src/env-example.test.ts` + `apps/privacy-issuer/src/env-example.test.ts` fail
   `pnpm test` (and so CI) on any drift in either direction.
5. ~~The merchant payment-accounts settings page (API route exists, no UI)~~ — **CLOSED
   2026-12-23**: `apps/web/app/dashboard/[storeId]/payments/` (list, create, activate/disable,
   one-active-per-provider conflict surfaced; `e2e/m6-payment-accounts.spec.ts`).
6. ~~No per-route rate limit on the download or credential-claim routes~~ — **CLOSED 2026-12-23**:
   downloads 30/min, credential-claim / claim-challenge / verifier-challenge creation 10/min per IP
   (THREAT_MODEL T12/T19; `apps/api/src/per-route-rate-limits.test.ts`).

New from M5, this milestone's own deferred scope (`docs/M5_DESIGN.md` §7), restated as concrete
next steps rather than a list of gaps:

7. A Preview-network deployment (needs a funded seed; the faucet needs a human captcha). The devnet
   path is done: `PurchaseEntitlementIssuerChain` is the real `MidnightProviders`-backed signer, and
   the chain integration test passes against the local devnet.
8. ~~A dedicated Vite island~~ — **DONE** (was closed by the later M5 work itself):
   `packages/midnight-credentials` is exactly that island (Midnight.js 6 in an isolated Vite build,
   synced into `apps/web/public/credentials/` by `credential-island-sync.mjs`; CI asserts it
   published).
9. The buyer claim/prove/verify flow — **DONE in substance, at different paths than sketched**: the
   verifier endpoints are `POST`/`GET .../credential-challenges` (fresh challenge, settled from the
   chain's `fulfilled` set) and the panel lives on the buyer's order page
   (`apps/web/app/s/[slug]/orders/[orderId]`), not at `/credentials/*`. Only an account-level
   `/account/credentials` list does not exist (buyers have no accounts — the order id is the
   capability — so it may never).
10. A real secret-backend integration (KMS, Vault, or similar).
11. Holder binding on `credential-claim`: the ed25519 signature check is done (proof of
    possession), and since 2026-12-23 the signature also covers a **server-issued one-time claim
    challenge** (`claimMessage` v2, `credential_claim_challenges`, THREAT_MODEL T11). **Partially
    closed 2026-12-23 (wallet-derived opening):** with a DApp Connector 4.x wallet present, the
    island derives the holder secret and salt from a deterministic wallet `signData` signature
    over `veilcommerce:wallet-holder:v1|<networkId>|<scopeHex>|<entitlementId>` (HKDF-SHA256,
    `packages/midnight-credentials/src/island/wallet-claim.ts`), so the opening is recoverable
    from the wallet after storage loss (restore path checks the re-derived commitment against the
    descriptor, which now exposes the claimed commitment). Still open: the server does not verify
    wallet control at claim time (the connector signature format — schnorr_bip340 /
    ecdsa_secp256k1_sha256 — needs validating against a real 1AM/Lace wallet on Preview first),
    so the claim remains trust-on-first-claim for whoever holds the order id.
12. ~~Alerting on repeated issuer signing failures (T7)~~ — **CLOSED 2026-12-23**: the 3rd failed
    issue signing (and every failed revoke signing) logs `alert: 'issuer_signing_failures'` and
    appends a platform-level audit event (`apps/worker/src/jobs/credential-issuance.ts`). Same-day
    review fix: a fully unreachable issuer dies in the reconciliation probe before the counter can
    move, so that path alerts on the BullMQ attempt number (same threshold).

13. (Found by the 2026-12-23 adversarial review, open) The member-role (read-only) view of the
    payments page has no test: `canManageStore` itself is unit-tested, but no e2e registers a
    member because no invite flow exists in the UI yet. Cover it when memberships become
    reachable from the UI.
