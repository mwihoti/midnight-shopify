# @veilcommerce/web

Next.js 16 (App Router) front end: landing, pricing, merchant dashboard, storefronts, checkout
and account pages. **M0 status:** landing + pricing hypothesis + honest placeholders for the M1
routes. No authentication, data access, payments or Midnight code lives here yet.

## Routes (M0)

| Route                                         | What it is                                                         |
| --------------------------------------------- | ------------------------------------------------------------------ |
| `/`                                           | Landing: provisional name, pre-alpha/testnet badge, trust boundary |
| `/pricing`                                    | Plan section 12 pricing _hypothesis_, labelled not implemented     |
| `/register`, `/login`, `/dashboard`, `/admin` | Static placeholders: "arrives in M1 (multi-tenancy milestone)"     |
| `/dev/hushh-pay`                              | DEVELOPER PREVIEW of the "Pay with Hushh" island; 404 unless local |

Storefront routes (`/s/[slug]`, ...) are not registered yet and fall through to `not-found.tsx`.

## Commands

Run from the repo root (`pnpm --filter @veilcommerce/web <script>`) or from this directory.

| Script            | Purpose                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `pnpm dev`        | `next dev` on <http://localhost:3000>                                                    |
| `pnpm build`      | `next build` (memory heavy, ~2 GB; run alone)                                            |
| `pnpm start`      | Serve the production build on port 3000                                                  |
| `pnpm typecheck`  | `tsc --noEmit`                                                                           |
| `pnpm lint`       | `eslint .` (root flat config)                                                            |
| `pnpm test`       | Vitest unit tests (`lib/**/*.test.ts`)                                                   |
| `pnpm e2e`        | Playwright smoke tests in `e2e/` (see below)                                             |
| `pnpm hushh:sync` | Build + publish the Hushh island to `public/hushh/` (also runs as `predev` / `prebuild`) |

Note on pnpm 12: `pnpm run` may auto-install when a manifest drifts from the lockfile. During
concurrent work prefer the binaries directly (`./node_modules/.bin/tsc -p tsconfig.json --noEmit`).

### End-to-end tests

```sh
pnpm --filter @veilcommerce/web exec playwright install chromium   # once
cp .env.example .env                                                # repo root, if missing
pnpm test:e2e                                                       # from repo root
```

Locally `playwright.config.ts` reuses a running `pnpm dev` or starts one; with `CI=true` it runs
`pnpm build && pnpm start` first. The smoke spec asserts the landing badge text, the pricing
hypothesis label, the M1 placeholders, and the security header baseline.

## Environment

The app reads **only `NEXT_PUBLIC_*` variables**, validated through `loadPublicEnv` from
`@veilcommerce/config` (`lib/public-env.ts`). Server-only variables are never imported by this
package. Required:

| Variable                                | Example (from `.env.example`)                             |
| --------------------------------------- | --------------------------------------------------------- |
| `NEXT_PUBLIC_APP_ENV`                   | `local`                                                   |
| `NEXT_PUBLIC_APP_BASE_URL`              | `http://localhost:3000`                                   |
| `NEXT_PUBLIC_API_BASE_URL`              | `http://localhost:4000`                                   |
| `NEXT_PUBLIC_SUPABASE_URL`              | `http://localhost:54321` (optional until M1)              |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`         | `sb_publishable_PLACEHOLDER` (optional until M1)          |
| `NEXT_PUBLIC_MIDNIGHT_NETWORK_ID`       | `undeployed` (never mainnet)                              |
| `NEXT_PUBLIC_MIDNIGHT_CONTRACT_ADDRESS` | empty until M5                                            |
| `NEXT_PUBLIC_HUSHH_NETWORK`             | `undeployed` (or `preprod`; never mainnet, never preview) |
| `NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE`      | `/hushh/zk`                                               |

`next.config.ts` loads the **repo-root `.env`** (Node's built-in `process.loadEnvFile`) before
Next inlines `NEXT_PUBLIC_*`, so one env file serves every app. Next's usual `apps/web/.env*`
files still work as local overrides. A missing or invalid variable fails `next build` / `next dev`
with every problem listed. A mainnet network id is refused unless `NEXT_PUBLIC_APP_ENV=production`.

**Vercel:** no `.env` exists there, so `next.config.ts` (`lib/vercel-env.ts`) derives
`NEXT_PUBLIC_APP_BASE_URL` from the deployment URL and defaults `NEXT_PUBLIC_APP_ENV` / `APP_ENV`
to `sandbox`; project-level variables win. The project's **Root Directory must be `apps/web`**;
without it Vercel runs the root `turbo run build`, fails on the Compact compiler and serves a
`404 DEPLOYMENT_NOT_FOUND` page (the root `vercel.json` now fails fast with a message instead).
Vercel picks `pnpm@12.4.2` from `packageManager` by itself; `vercel.json` here only sets the
framework and `pnpm run build`. The Hushh island is skipped there with a warning because Vercel has
no Compact compiler. Full procedure: `docs/RUNBOOK.md` §10.1.

## "Pay with Hushh" island (TESTNET · NIGHT has no monetary value)

The buyer-side Hushh payment UI is **not** part of the Next bundle. `@veilcommerce/payments-hushh` builds
it with Vite (`build:island`: plain DOM, Midnight ledger-v9 + compact-runtime 0.21.0 WASM, midnight-js
5.0.2) and `scripts/hushh-sync.mjs` publishes it to `public/hushh/` (gitignored, ~24 MB on disk of which
~13.6 MB is fetched for one deposit):

- `public/hushh/hushh-pay.js` (+ `chunks/`, `assets/*.wasm`): the island; `components/PayWithHushh.tsx`
  imports it at runtime from that URL (`turbopackIgnore` / `webpackIgnore`), shows a `Skeleton` until
  mounted and an "Island bundle unavailable" alert if the file is missing.
- `public/hushh/zk/hushh_vault/{keys,zkir,compiler}`: the Compact 0.36.1 zk assets `FetchZkConfigProvider`
  fetches (the deposit prover key is what the wallet's prover needs).

`hushh:sync` runs before `next dev` / `next build`; it needs the Compact CLI with toolchain 0.36.1 (see
`packages/payments-hushh/README.md`). Without it the script warns and skips (hard failure with `CI=true`
or `VEIL_REQUIRE_COMPACT=1`); `HUSHH_SYNC=skip` skips it on purpose. The Playwright job that runs
`e2e/hushh-pay.spec.ts` therefore needs the Compact toolchain installed.

`/dev/hushh-pay` (`lib/dev-routes.ts`: `NEXT_PUBLIC_APP_ENV=local`, and `APP_ENV` local or unset,
otherwise 404) lets a developer paste an invoice's `payInstructions` JSON (the payments-hushh localnet e2e
prints one; `lib/hushh-sample-instructions.ts` holds a valid sample that cannot pay anybody), mount the
island and drive it with Lace / 1AM on the invoice's network. The route's report-only CSP additionally
allows `'wasm-unsafe-eval'` and the localnet indexer / proof-server origins (`next.config.ts`, second
`headers()` entry); no other route gets them. A real deposit through a wallet has not been exercised in
CI (headless browsers cannot approve wallet prompts); the spec proves the bundle loads, the WASM
commitment check runs and the island reaches "No Midnight wallet detected".

## Conventions

- Design system: `@veilcommerce/ui` (tokens via `app/globals.css`, components imported from the
  package root). Workspace packages are consumed as TypeScript source via `transpilePackages`.
- Dark mode: `.dark` class on `<html>`, persisted in the `vc-theme` cookie and rendered on the
  server (`lib/theme.ts`, `components/theme-toggle.tsx`). No inline scripts.
- Security headers (`lib/security-headers.ts`): nosniff, frame denial, referrer policy,
  permissions policy, HSTS in production, `poweredByHeader: false`, and a
  **report-only** Content-Security-Policy. Enforcing CSP with nonces is M6 work.
- Labelling rule: every non-production or not-yet-implemented thing says so in text
  (`components/labels.tsx`, `Badge variant="testnet" | "simulation"`).
- Copy rule (plan section 7): payments settle with the merchant's provider; Midnight carries
  purchase entitlements only. Never claim anonymity or private payments.
