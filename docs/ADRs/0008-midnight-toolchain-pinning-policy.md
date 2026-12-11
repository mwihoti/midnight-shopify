# ADR-0008: Midnight toolchain pinning policy

- Status: Accepted (M0 engineering policy; version values are re-validated per milestone)
- Date: 2026-12-10
- Deciders: project owner (human); drafted by the M0 docs agent from the Midnight spike
- Related: plan §2 ("Pin the validated tuple and lockfile; do not combine incompatible examples"),
  §7, §13; ADR-0005; **docs/spikes/midnight-research.md** (the single source of truth for the
  current validated versions; this ADR deliberately does not duplicate its tables)

## Context

Midnight ships several independently versioned parts (Compact devtools CLI, Compact toolchain,
Compact language, compact-runtime, Midnight.js, wallet SDK, DApp Connector API, proof server,
indexer, node). The official support matrix lists combinations that are known to work and known
to fail; mismatches surface as runtime errors such as `Version mismatch: compiled code expects
0.22.0` or `EraMismatchError` (spike §1, "Known incompatible combinations"). Several official
example repositories are archived, some docs pages still describe the previous ledger era, and
Midnight.js changed npm scope between major versions (spike §1, flags 2 and 3). Copying snippets
from mixed sources is the primary way to end up with a broken, hard-to-diagnose setup.

## Decision

1. **One validated tuple, recorded once.** The validated set of versions (toolchain, language,
   runtime, Midnight.js, wallet SDK, DApp Connector, proof server, indexer, node, Node.js) lives
   in `docs/spikes/midnight-research.md` §1 together with the primary sources and the date they
   were verified. Code, Dockerfiles, compose files, CI and package manifests must use exactly those
   values. Nothing else in the repo restates the table; link to it.
2. **Pin exactly.** Every Midnight npm dependency is pinned to an exact version (no `^`/`~`), the
   pnpm lockfile is committed, and the workspace `overrides` (`pnpm-workspace.yaml`) pin a single
   copy of each WASM package currently in the dependency graph: `@midnightntwrk/ledger-v9 1.0.2`
   and `@midnightntwrk/onchain-runtime-v4 4.0.2`. `zkir-v3` and the wallet SDK are added to the
   overrides when M5 introduces the packages that depend on them (nothing pulls them in today, so
   an override would pin nothing). The second `@midnight-ntwrk/compact-runtime` copy (0.16.0,
   aliased `compact-runtime-ledger8` inside `midnight-js-protocol`) is intentional upstream
   ledger-8 compatibility code and is not overridden. Docker images are pinned by tag (and digest
   where the official example provides one).
3. **Pin the compiler, not "latest".** CI and local docs install the Compact CLI from a pinned
   release tag (`compact-v0.5.3`, never `releases/latest`), CI verifies the installer script's
   SHA-256 before executing it, and then `compact update <pinned toolchain version>` is run. A bare
   `compact update` (which may fetch a toolchain newer than what public networks accept) is never
   used in CI or docs. The contract package's `compile` scripts may use the `+<version>` toolchain
   selector.
4. **Never mix example versions.** Code is taken only from sources that match the pinned tuple
   (the spike names the current reference repositories and flags archived/obsolete ones). Snippets
   from pages that carry a "previous ledger" banner, from archived repos, or from a different
   Midnight.js major are not copied, even for "structure". When an API is unclear, verify against
   the installed package's types or the official docs for the pinned version; do not invent SDK
   methods (plan §13).
5. **Upgrade as a unit.** Moving to a new tuple is a deliberate change: update the spike document
   (or a successor validation doc) with the new matrix row and sources, bump every pin together in
   one PR, recompile contracts, re-run the contract test suites and the local network test, and
   record the recompiled verifier-key impact (spike flag 4: a recompile can change verifier keys,
   so deployed contracts need a maintenance authority and recorded `contract-manifest.json` hashes).
6. **Record what was deployed.** Every contract deployment records toolchain version, language
   version, runtime version, source commit, compiler artifacts hashes, network id and contract
   address (plan §7).
7. **Network guard.** `MIDNIGHT_NETWORK_ID` defaults to `undeployed` and any id containing
   `mainnet` is refused by `packages/config` (`productionMoneyViolations`, `loadPublicEnv`)
   regardless of `APP_ENV` / `ALLOW_PRODUCTION_PAYMENTS`; `apps/privacy-issuer` refuses it a second
   time on its own (including endpoint hosts that name a mainnet). Enabling mainnet after the MVP is
   a code change with its own ADR, not a configuration flag.

## Consequences

Positive:

- Reproducible builds and a clear answer to "which versions are we on" (one file).
- Version drift is caught at PR time (lockfile + CI compile) rather than at runtime on a network.
- Dependabot cannot silently bump Midnight packages because the exact-pin + overrides policy
  requires the spike doc to change too; reviewers must treat such PRs as tuple upgrades.

Negative:

- Upgrades are heavier (one PR touches many files and reruns long tests).
- Pinning the proof server/indexer/node images means local devnet lags upstream until a
  deliberate bump.

## Alternatives considered

| Alternative                      | Why not                                                                      |
| -------------------------------- | ---------------------------------------------------------------------------- |
| Track `latest` for CLI/toolchain | Public networks lag the newest toolchain; builds break non-deterministically |
| Caret ranges for Midnight.js     | Majors change npm scope and ledger era; minors have broken artifacts before  |
| Per-package independent upgrades | The matrix only guarantees tuples, not individual versions                   |

## Follow-ups

- Contracts agent: `contracts/purchase-entitlement` compile/test scripts follow this policy.
- `packages/midnight`: add the pinned `@midnightntwrk/*` and `@midnight-ntwrk/compact-runtime`
  dependencies when M5 starts, and extend the workspace `overrides` with `zkir-v3` / `wallet-sdk`
  at that point (spike "Root changes requested"; the ledger/on-chain-runtime overrides exist since
  the M0 verification round).
- CI (`.github/workflows/ci.yml`, job `contracts`) installs the CLI from the pinned release tag with
  a SHA-256 check and runs `compact update <pinned>`; keep `COMPACT_CLI_RELEASE_TAG`,
  `COMPACT_INSTALLER_SHA256` and `COMPACT_TOOLCHAIN_VERSION` equal to the spike's table.
