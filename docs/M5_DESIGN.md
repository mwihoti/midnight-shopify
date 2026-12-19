# M5 design: Midnight purchase-entitlement contract, issuer, and issuance/revocation wiring

Status: as-built contract for milestone M5 (plan §7-8), partial. Extends `docs/M4_DESIGN.md`
(entitlements, outbox, delivery). Folded into `docs/M5_REPORT.md` at gate close, the same pattern
M1-M4 followed.

M5 acceptance gate (plan §8): **issuer, commitments, wallet connect, claim/prove/revoke, and a
test-network deployment.** This milestone delivers the first three items' backend half
(commitments, issuer, revoke) against a real in-process contract simulation; wallet connect,
`proveEntitlement` from a browser, and any test-network deployment are explicitly deferred (§7).

---

## 1. Scope

In scope: the `purchase-entitlement` Compact contract (commitments, revocation, rotation,
membership proof circuits); `apps/privacy-issuer`'s real signer
(`MidnightSimulationSigner`) backed by an in-process `@midnight-ntwrk/compact-runtime` simulation
of that contract; a secret-reference resolver limited to one deliberately-insecure local scheme;
`apps/worker`'s `issue_credential`/`revoke_credential` job processors, reconciled by commitment
before any resubmit; a `privacy_credentials` repository with the same guarded-transition
discipline as every other status column in this codebase; and one buyer-facing API route,
`credential-claim`, that creates a `privacy_credentials` row and enqueues issuance.

Out of scope, deferred (restated so M5 is not mistaken for "feature-complete Midnight privacy",
and so a future milestone picks these up deliberately rather than rediscovering them):

1. **Any Midnight devnet or Preview-network deployment.** The host this was built on had ~245 MB
   free RAM and nearly exhausted swap when last measured (`docs/spikes/midnight-spike.md`); running
   a local devnet (node + indexer + proof server) was not attempted again this milestone. No
   transaction from this codebase has ever reached a real Midnight network.
2. **The buyer-facing browser wallet / commitment UI.** `@midnight-ntwrk/compact-runtime`'s
   `persistentHash`/`persistentCommit` (needed to compute a real commitment client-side)
   transitively pull in `@midnightntwrk/onchain-runtime-v4`, a native/WASM package. Bundling that
   into `apps/web` (a Next.js app) is the same scale of problem `packages/payments-hushh` already
   solved with a dedicated Vite island — not attempted this milestone, so `/account/credentials`,
   `/credentials/challenge` and `/credentials/verify` do not exist yet.
3. **`proveEntitlement` from any real caller.** The circuit exists and is simulation-tested
   (`contracts/purchase-entitlement/test/purchase-entitlement.sim.test.ts`), but nothing in
   `apps/api`/`apps/worker`/`apps/web` calls it — there is no verifier endpoint, no challenge
   issuance, no nullifier tracking outside the contract's own `nullifiers` set.
4. **Any secret backend other than `local-dev://`.** `vault://`, `arn:aws:kms:...`,
   `projects/.../secrets/...` all parse correctly (`secret-resolver.ts`) but resolve to
   `NotConfiguredSigner` — there is no real KMS/Vault/Secret Manager integration in this build.
5. **Holder binding on the claim route.** `credential-claim` accepts any syntactically valid
   32-byte commitment hex from whoever holds the order id; there is no proof that the caller
   actually derived that commitment from a secret they hold. This is a direct consequence of (2):
   real holder binding needs the browser-side commitment computation this milestone does not build.
6. **Contract-level duplicate-issuance guard.** `HistoricMerkleTree` has no `findPathForLeaf`
   equivalent usable from inside a circuit (unlike the M0 spike's `Set`, which had `.member()`).
   Dedup moves to the DB layer (`privacy_credentials_entitlement_id_unique`, §4) instead.

## 2. Contract: `HistoricMerkleTree` membership, not `Set` membership

`contracts/purchase-entitlement/src/purchase-entitlement.compact` evolves the M0 spike contract
(`docs/spikes/midnight-spike.md` §7 "Recommended M5 approach", item 1) from `Set<Bytes<32>>` to
`HistoricMerkleTree<16, Bytes<32>>`, so that `proveEntitlement` discloses only a tree ROOT, not
which leaf (issuance event) is being proven — the anonymity set becomes "up to 2^16 entries ever
issued," not "exactly one disclosed entry." Verified against the real pinned Compact compiler
0.37.0, not assumed from documentation; every ledger ADT method and stdlib circuit used
(`HistoricMerkleTree`, `MerkleTreePath`, `merkleTreePathRoot`, `blockTimeLt`) is taken from the
official ledger-ADT and standard-library reference docs.

Ledger fields: `issuer` (the authorised issuer pk), `entitlements` (the tree), `revokedHandles`
(a `Set`, keyed by `persistentHash([domain, commitment])` rather than the raw commitment, so a
revocation entry is never byte-identical to anything an observer saw land in the tree's insert
calldata), `nullifiers` (a `Set`, scoped per-epoch by `challengeNullifier`'s `epoch: Uint<64>`
argument, bounding cross-epoch collisions — the nullifier set itself still grows forever; periodic
pruning is an M6+ operational concern, not implemented).

Circuits: `deriveIssuerPk`, `entitlementCommitment`, `revocationHandle`, `challengeNullifier`,
`rotateIssuer`, `issue`, `revoke`, `proveEntitlement`.

Two correctness properties worth recording because they were the actual hard part of this
contract, not the ledger-ADT plumbing:

- **A CRITICAL soundness fix**, independently confirmed against a Midnight forum report of the
  same pitfall (forum.midnight.network topic 1282, Aug 2026): `merkleTreePathRoot` only proves
  "this path is consistent with some past root" — it does NOT by itself prove the path's leaf is
  the value the caller just derived from their own witnesses. Omitting `assert(path.leaf == c)`
  would let any caller replay ANOTHER holder's real, publicly reconstructible path (indexers see
  every disclosed `issue()` argument) while supplying unrelated scope/entitlementId/holder
  witnesses — decoupling "I hold an opening" from "that opening is a tree member" entirely. The
  assert is load-bearing, not defensive style.
- **`revoke()` does not check tree membership**, only that the handle is not already in
  `revokedHandles`. This is intentional — the issuer is a trusted party in this design, and the
  contract's job is to make revocation durable and queryable, not to re-verify an issuance that
  already happened under the issuer's own signature. A simulation test
  (`packages/midnight/src/simulation.test.ts`) originally asserted the opposite (that revoking an
  unissued commitment should fail) and was corrected to assert the actual, intended behaviour once
  the test failure surfaced the real contract semantics — not a contract bug, a wrong test
  assumption.

28/28 simulation tests pass against the real compiled contract (no mocking of circuit logic).

## 3. Issuer: a real in-process simulation, not a mock

`apps/privacy-issuer` is still the only process that may resolve `ISSUER_SECRET_REF` or submit
`issue`/`revoke` (plan §2, §7 — unchanged boundary). What changed is what happens once it does.

- **`packages/midnight/src/simulation.ts`** (`PurchaseEntitlementSimulation`) deploys the real
  compiled `purchase-entitlement` contract through `@midnight-ntwrk/compact-runtime`'s
  `createCircuitContext`/`createConstructorContext`/`sampleContractAddress`, entirely in-process:
  no proof server, no node, no indexer. `issue`/`revoke`/`rotateIssuer` call the contract's real
  `impureCircuits`; `findByCommitment` reads the real `entitlements` tree and `revokedHandles` set
  via `pureCircuits`. State lives only in that process's memory and is lost on restart — this is a
  development/test harness standing in for a real deployment, not a lightweight reimplementation
  of the contract's logic.
- **`apps/privacy-issuer/src/secret-resolver.ts`** parses `ISSUER_SECRET_REF` by scheme
  (`^([a-z][a-z0-9+.-]*):\/\/(.+)$`). Only `local-dev://<name>` resolves to real key material
  (`resolveLocalDevSecret`: SHA-256 of a fixed string, `veilcommerce:local-dev-issuer-key:<name>` —
  deterministic, deliberately insecure, and only ever meant to let the same `name` deploy the same
  simulated contract across a dev session). Every other scheme throws
  `UnsupportedSecretBackendError`, caught by `resolveSigner()` in `apps/privacy-issuer/src/app.ts`
  and turned into a `NotConfiguredSigner` carrying that error's message as its `reason` — never a
  crash at boot.
- **`apps/privacy-issuer/src/midnight-simulation-signer.ts`** (`MidnightSimulationSigner`)
  implements the pre-existing `IssuerSigner` port (`describe`/`issue`/`revoke`/`findByCommitment`)
  against one `PurchaseEntitlementSimulation` instance, built once at boot via
  `MidnightSimulationSigner.create(issuerSecretKey, options)`. `parseCommitmentHex` validates the
  32-byte hex shape before it ever reaches the contract, answering `400 BAD_REQUEST` on anything
  else via the project's existing `AppError` convention.
- **`apps/privacy-issuer/src/signer.ts`**: `NotConfiguredSigner`/`IssuerNotConfiguredError` were
  generalised to carry an optional `reason` string (previously a hardcoded "arrives in M5"
  message, now stale now that M5 exists for one scheme) and the error class's HTTP mapping moved
  from `501 NOT_IMPLEMENTED` to `503 UPSTREAM_UNAVAILABLE` — once a real implementation exists for
  `local-dev://`, "not configured" for every other scheme is a deployment/configuration gap, the
  same class `ISSUER_INTERNAL_TOKEN` being unset already was, not a genuinely missing feature.

`GET /health`'s `issuerKeyLoaded` now reflects `signer.status !== 'not_configured'` instead of a
hardcoded `false`; `GET /v1/issuer/info`'s `status` is `'ready'` for `local-dev://`, carrying a
real (freshly sampled, never previously deployed) `contractAddress`.

## 4. Database: `privacy_credentials`, guarded transitions

No new migration — `privacy_credentials` was already created with full RLS in an earlier
milestone as forward scaffolding (same pattern M4's §1 recorded for `entitlements`/
`download_tokens`/`outbox_jobs`); M5 is the first milestone to read and write it.

`packages/db/src/repositories/privacy-credentials.ts` (`privacyCredentialsRepository`):

- `createForEntitlement` / `claimForEntitlement` — insert with `onConflictDoNothing` on
  `privacy_credentials_entitlement_id_unique`, then (for `claimForEntitlement`) enqueue one
  `issue_credential` outbox job with dedupe key `issue_credential/<credentialId>` inside the same
  transaction — the exact "idempotent primary-entity insert plus idempotent outbox enqueue"
  pattern `fulfillmentRepository.fulfillOrder` already established in M4. Calling it twice, even
  with a different (ignored) commitment on the second call, creates one row and enqueues one job.
- `markIssuing`/`markActive`/`markIssueFailed`/`markRevoked` — every write's `WHERE` clause names
  the legal source status(es) from `CREDENTIAL_TRANSITIONS`
  (`unclaimed|issue_failed -> issuing -> active -> revoked`), never a read-then-write. This is what
  makes the crash-recovery bug in §6 a one-line fix rather than a redesign: the guard rails were
  already in place, the processor just needed to drive through them correctly.

## 5. Worker: issue/revoke processors, reconcile-by-commitment

`apps/worker/src/issuer-client.ts` (`IssuerClient`) is a small HTTP client for
`apps/privacy-issuer`'s `/v1/issue`, `/v1/revoke`, `/v1/commitments/:commitment` and
`/v1/issuer/info`, matching the same "apps talk only over HTTP" boundary `apps/api`'s payment
adapters already followed for out-of-process services. A non-2xx response raises
`AppError('UPSTREAM_UNAVAILABLE', ...)`.

`apps/worker/src/jobs/credential-issuance.ts` adds `processIssueCredential`/
`processRevokeCredential` to the pre-existing job-schema file (the `credential-issuance` queue
existed since M0/M4 as an acknowledge-only stub; this milestone gives it real processors):

- **`processIssueCredential`**: no-ops if already `active`/`revoked`. If the row is `issuing` or
  `issue_failed` (a prior attempt that might have actually reached the issuer before crashing),
  reconciles via `findByCommitment` FIRST: `'unknown'` is a hard failure (never guess); `'issued'`
  or `'revoked'` means the earlier attempt actually succeeded server-side even though the DB row
  never heard about it, so the row is repaired to match (replaying the legal
  `issue_failed -> issuing -> active` transition before `markActive`, §6) and NOT resubmitted;
  `'absent'` means it is safe to attempt fresh. Only then does it call `markIssuing`, attempt
  `issuer.issue(...)`, and `markActive` on success or `markIssueFailed` (re-throwing) on failure.
- **`processRevokeCredential`**: no-ops if already `revoked`; throws if not `active` (there is no
  legal revoke from any other state); same reconcile-by-commitment-first discipline before calling
  `issuer.revoke(...)`.

This is the file header's own long-standing policy — "reconcile by commitment before resubmitting
... an `unknown` result must NOT be retried" — finally given processors to enforce it, not a new
rule invented this milestone.

`apps/worker/src/index.ts`'s `credential-issuance` queue dispatch now routes `issue_credential`/
`revoke_credential` job names to these processors and calls `settleOutboxRow` around them, the
same shape the `delivery` queue's dispatch already used for M4's processors.

## 6. API: credential-claim, nested under the order path

`apps/api/src/routes/v1/credentials.ts`:
`POST /public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-claim`, body
`{ commitment: <64 hex chars> }`.

Deliberately nested under the order id rather than the plan's illustrative bare
`/entitlements/:id/credential-claim`, to preserve the established "the order id IS the capability"
anti-enumeration property (`docs/M3_DESIGN.md` §10 deviation 7, reused again in M4 for downloads):
no session is required, only knowledge of the order id, and the entitlement must both belong to
that order AND be `active` or the route answers the byte-identical `404 NOT_FOUND` used by every
other failure mode on this route (wrong order, cross-order entitlement, revoked entitlement,
unknown entitlement — none distinguishable from outside). A malformed commitment answers `400`
before any database write. On success, the route calls
`privacyCredentialsRepository.claimForEntitlement` and returns the `privacy_credentials` row
(`PrivacyCredentialDto`); calling it twice, even with a different commitment the second time,
returns the identical row and queues no second `issue_credential` job (§4's idempotency).

Full-text documentation lives in `apps/api/routes.md`'s M5 section.

## 7. What a real deployment would still need (not built, for the next milestone to pick up)

Restating §1's deferrals as forward-looking next steps, not just a list of gaps:

1. A funded Preview-network deployment. The local devnet part is done (2026-12-19): the real
   `MidnightProviders`-backed signer, `PurchaseEntitlementIssuerChain`, passes the chain integration
   test. Preview still needs a funded seed and a human to pass the faucet captcha.
2. A dedicated Vite island (mirroring `packages/payments-hushh`) so `apps/web` can compute a real
   commitment client-side without bundling `@midnightntwrk/onchain-runtime-v4` into Next.js.
3. `/account/credentials`, `/credentials/challenge`, `/credentials/verify` — the actual
   claim/prove/revoke buyer flow, including a verifier endpoint that issues a fresh challenge,
   binds it into `challengeNullifier`, and checks `proveEntitlement`'s result.
4. A real secret-backend integration (KMS, Vault, or similar) so `ISSUER_SECRET_REF` schemes other
   than `local-dev://` resolve to something real.
5. Holder binding on `credential-claim`: the ed25519 signature check now exists (proof of possession
   of the holder key). Still open: a server-issued challenge the holder signs over, and a
   wallet-derived commitment. The claim is trust-on-first-claim until then (THREAT_MODEL T11).
