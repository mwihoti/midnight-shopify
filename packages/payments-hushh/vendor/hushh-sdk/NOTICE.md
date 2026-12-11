# NOTICE: vendored Hushh Protocol SDK

This directory contains third-party source code.

| Field           | Value                                                                                   |
| --------------- | --------------------------------------------------------------------------------------- |
| Upstream        | https://github.com/Kali-Decoder/midnight-hushhprotocol (`packages/sdk`, `midnight/contracts`) |
| Package name    | `@nikku876/hushh-sdk` (upstream version 0.1.1 "Unreleased" at the vendored commit)      |
| Commit          | `451c67c` (2026-12-06)                                                                  |
| Vendored on     | 2026-12-11                                                                              |
| Licence         | MIT, "Copyright (c) 2026 Hushh Protocol contributors" (see `LICENSE` in this directory) |
| Author          | Hushh Protocol / Nikku.Dev (MidSkills)                                                  |

## Why vendored instead of `npm install @nikku876/hushh-sdk`

The only published npm release, `@nikku876/hushh-sdk@0.1.0`, carries `"license": "UNLICENSED"` in its
manifest. The repository's `LICENSE` and `CHANGELOG.md` (0.1.1, unreleased: "Licensed under MIT (0.1.0 was
published as UNLICENSED) ... No code changes from 0.1.0") make the source MIT, so we vendor the MIT source
at the commit above rather than depend on the UNLICENSED artifact. `@nikku876/hushh-kit` is not on npm at all.

**Switch to the npm package once an MIT release exists** (0.1.1 or later with `"license": "MIT"` in the
published manifest). Until then, update this directory by copying `packages/sdk/src/*.ts`,
`packages/sdk/test/simulator.ts`, `LICENSE`, `CHANGELOG.md`, `README.md` and `midnight/contracts/*.compact`
from the new commit and re-applying the modifications listed below.

## What is vendored

- `src/*.ts` and `src/contracts/{vault,registry}.ts`: the whole SDK source (about 1000 lines).
  `src/contracts/managed/**` (upstream's copies of the compiled contract modules) is deliberately NOT
  vendored: `scripts/compile.mjs` recompiles the Compact sources with the same toolchain into
  `../../src/managed/` and `test/compat.test.ts` proves the pure circuits agree with upstream's build.
- `test/simulator.ts`: upstream's in-process compact-runtime simulator (the ported test suites live in
  `../../test/vendor-*.test.ts`).
- `LICENSE`, `CHANGELOG.md`, `README.md`: upstream files, unmodified. The README's install and
  `npm run sync` instructions describe the upstream monorepo, not this package.
- `../../contracts/hushh_vault.compact` and `night_registry.compact`: copies of
  `midnight/contracts/*.compact`, verbatim apart from whitespace: a five-line provenance header (four
  comment lines plus a blank line) is prepended and upstream's leading blank line is dropped. The
  compiled circuits (`.zkir`) are byte-identical to upstream's; only source line numbers inside
  `CompactError` messages shift.

## Local modifications (keep this list complete)

No cryptographic or protocol logic was changed. Every edit is marked with a `VeilCommerce` comment.

1. `src/contracts/vault.ts`, `src/contracts/registry.ts`: import path changed from
   `./managed/<contract>/index.js` to `../../../../src/managed/<contract>/contract/index.js` (our own
   Compact 0.36.1 output, gitignored).
2. `src/notes.ts`, `readLe()`: `BigInt(bytes[i])` -> `BigInt(bytes[i]!)`. Non-null assertion only, needed
   under this repository's `noUncheckedIndexedAccess`; `i` is always in range.

Everything else is byte-identical to upstream. This directory is excluded from ESLint and Prettier (root
`eslint.config.js` / `.prettierignore`) so diffs against upstream stay readable, but it is type-checked with
the repository's strict `tsconfig` (`pnpm --filter @veilcommerce/payments-hushh typecheck`).

## Toolchain the upstream code targets

Compact toolchain 0.36.1 (language 0.28.0), `@midnight-ntwrk/compact-runtime` 0.21.0 (exact; compiled
modules call `checkRuntimeVersion('0.21.0')`), `@midnight-ntwrk/compact-js` 3.0.2 (npm marks this
version deprecated in favour of the `@midnightntwrk` scope; kept because it is what the vendored code
and Midnight.js 5.0.2 expect), `@midnightntwrk/midnight-js-*` 5.0.2, `@midnightntwrk/ledger-v9` 1.0.2,
`tweetnacl` 1.0.3, `@noble/hashes` 2.x. These differ from the rest of VeilCommerce (0.37.0 / 0.22.0 /
Midnight.js 6.0.0) and must stay confined to `packages/payments-hushh`.
