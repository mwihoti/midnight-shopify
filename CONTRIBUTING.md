# Contributing to VeilCommerce

This is a pre-alpha, solo-developer project following [docs/BUILD_MVP_PLAN.md](docs/BUILD_MVP_PLAN.md).
Work one milestone at a time; do not add M(n+1) features while M(n)'s acceptance gate is open.

## Ground rules

- Never commit secrets, keys, wallet seeds or real provider tokens. `.env` is gitignored;
  `.env.example` holds placeholders only.
- Never target Midnight mainnet or live payment settings. Label every simulation, fake and stub.
  Hushh surfaces carry "TESTNET · NIGHT has no monetary value" and the honest privacy statement
  (`packages/payments-hushh/README.md`).
- Do not create paid infrastructure or external accounts without the owner's explicit approval.
- Do not weaken tenant isolation or validation to make a demo work.
- Use official provider and Midnight documentation for the pinned versions; do not invent APIs.

## Branches and commits

- `main` is protected in spirit: no direct pushes once CI exists; open a PR.
- Branch names: `<type>/<milestone>-<short-topic>`, for example `feat/m1-store-slugs`,
  `fix/m3-webhook-replay`, `docs/adr-0009-subdomains`, `chore/deps-weekly`.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/):
  `feat(api): ...`, `fix(db): ...`, `docs(adr): ...`, `test(commerce): ...`, `chore(ci): ...`,
  `refactor(...)`, `perf(...)`, `build(...)`. Scope = package or app name without the
  `@veilcommerce/` prefix. Use the imperative mood and keep the subject under 72 characters.
- Keep PRs small and focused. The description must state the milestone, what was tested, and
  anything that is a placeholder.

## Before opening a PR

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm format:check
```

All four must pass locally. CI (`.github/workflows/ci.yml`) runs the same four plus the database
migrations and builds, with the contract compile and simulation tests in a separate job
(`docs/BUILD_MVP_PLAN.md`, the verbatim plan copy, and generated files are listed in
`.prettierignore`). If you touched `contracts/`, also run
`pnpm contracts:compile && pnpm contracts:test` (requires the Compact CLI, see
[docs/RUNBOOK.md](docs/RUNBOOK.md) §5; without it the contracts package prints a SKIPPED banner
from the root scripts and only CI enforces it). After editing any `package.json`, run `pnpm install`
yourself and commit the lockfile; `pnpm run` only warns about drift (`verifyDepsBeforeRun: warn`).

Dependencies: pin exact versions (`.npmrc` sets `save-exact`). pnpm 12 blocks packages with
postinstall scripts until they are listed in `pnpm-workspace.yaml` `allowBuilds`; add an entry
only after reading what the script does. Midnight packages must follow
[ADR-0008](docs/ADRs/0008-midnight-toolchain-pinning-policy.md).

Two Compact toolchains live side by side ([ADR-0009](docs/ADRs/0009-hushh-payment-adapter.md)):
**0.37.0** is the default and is what `contracts/` and `packages/midnight` use (compact-runtime
0.22.0, Midnight.js 6); **0.36.1** is used only by `packages/payments-hushh` (compact-runtime 0.21.0,
Midnight.js 5.0.2) because the Hushh contracts deployed on preprod were built with it. Install the
second one with `compact update --no-set-default 0.36.1` (never a bare `compact update`, never change
the default), compile with `compact compile +0.36.1 ...` (the package script does this). Never change
the versions in `packages/midnight` or `contracts/purchase-entitlement` for Hushh, never import
`packages/payments-hushh`'s compiled modules from a package on the other runtime, and if you touched
`packages/payments-hushh` run `pnpm --filter @veilcommerce/payments-hushh test` (it recompiles).

`vendor/**` is upstream third-party code (today: `packages/payments-hushh/vendor/hushh-sdk`, MIT, pinned
to one upstream commit). Do not edit it to fix a problem in our code. To change it: re-sync the files
from a new upstream commit, re-apply the minimal local modifications, and update the directory's
`NOTICE.md` (commit, date, licence, the complete list of local changes); if a modification is
unavoidable, keep it minimal, mark it with a `VeilCommerce` comment and list it in `NOTICE.md`. The
directory is excluded from ESLint and Prettier so diffs against upstream stay readable, but it is
type-checked. Compiled upstream artefacts are never copied: contracts are recompiled from the verbatim
`.compact` sources and `test/compat.test.ts` must keep passing.

## Code conventions

- TypeScript strict, ESM (`"type": "module"`), `verbatimModuleSyntax`; in node packages use
  explicit `.js` extensions on relative imports and `import type` for types.
- Runtime validation with zod at every boundary (env, HTTP input, webhooks).
- Money: bigint minor units; no floating point for amounts.
- Standard error envelope via `AppError` from `@veilcommerce/shared`.
- Tests with Vitest next to the code (`*.test.ts`); Playwright for e2e in `apps/web/e2e`.
- `console.*` is a lint warning outside scripts, seeds, migrations and config files; use the
  pino logger.

## ADR process

Any decision that constrains future work (stack, data model shape, security boundary, provider,
routing, versions) gets an ADR in `docs/ADRs/`:

1. Copy `docs/ADRs/0000-template.md` to the next number (`NNNN-short-title.md`).
2. Status starts as `Proposed`; the owner changes it to `Accepted`. Decisions lifted from the plan
   without explicit confirmation carry
   `Accepted (proposed in plan, pending explicit confirmation)` and list the confirmations needed.
3. Supersede, do not rewrite: a changed decision gets a new ADR and the old one is marked
   `Superseded by ADR-XXXX`.
4. Add the ADR to the table in `docs/README.md` and update `docs/THREAT_MODEL.md` if a trust
   boundary changed.

## Security disclosure (placeholder)

There is no public deployment yet. Until a `SECURITY.md` with a contact address exists, report
suspected vulnerabilities privately to the repository owner (GitHub private vulnerability
reporting, if enabled, or a direct message); do not open a public issue. Do not test against any
deployment you do not own. A disclosure policy and response targets are an M6 deliverable.
