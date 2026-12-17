# @veilcommerce/web

Next.js 16 (App Router) front end: landing, pricing, merchant dashboard, storefronts, checkout
and account pages. It also **hosts the HTTP API** (`apps/api`, Fastify) as a route handler so one
Vercel project serves both (ADR-0010). **M0 through M4 done; M5 (Midnight privacy) partial —
issuer/worker/API issuance and revocation done in `apps/privacy-issuer`/`apps/worker`/`apps/api`,
nothing Midnight-related lives in this app yet:**
built-in email + password accounts, server-side sessions, the merchant shell, store list /
creation / settings / publishing, the merchant catalogue (products, private file upload with
server-side byte verification and quarantine), the public storefront with its product pages and a
cookie-backed cart whose totals are always computed by the server, buyer checkout and order-status
pages against server-side USDC/NIGHT pricing (M3), and a `/downloads/[token]` page plus a merchant
order-detail page with exception/refund actions (M4). No Midnight wallet code lives here yet — that
is M5. **M2 itself still ships no route, link or URL that returns asset bytes** from the merchant
file panel; the only download path added since is the M4 entitlement-gated one below
(ADR-0012 decision 6).

## Routes

| Route                                       | What it is                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                         | Landing: provisional name, pre-alpha/testnet badge, trust boundary, roadmap from `lib/milestones.ts` (M0-M4 done, M5 in progress)                                                                                                                                                                                                                                                                                                  |
| `/pricing`                                  | Plan section 12 pricing _hypothesis_, labelled not implemented                                                                                                                                                                                                                                                                                                                                                                     |
| `/register`                                 | Merchant registration (email, password, organisation name) → `POST /v1/auth/register` → `/dashboard`                                                                                                                                                                                                                                                                                                                               |
| `/login`                                    | Sign-in → `POST /v1/auth/login` → `?next=` (same-origin relative paths only) or `/dashboard`                                                                                                                                                                                                                                                                                                                                       |
| `/dashboard/**`                             | Requires a session (`layout.tsx` → `requireUser`); merchant shell with Stores / New store nav and a sign-out form                                                                                                                                                                                                                                                                                                                  |
| `/dashboard`                                | Store list (`GET /v1/stores`): name, slug, status pill, currency, your role, links to settings and (when published) to the storefront; empty state links to the new-store form                                                                                                                                                                                                                                                     |
| `/dashboard/stores/new`                     | New store form (name, slug pre-filled from the name until edited, currency `<select>`) → `createStoreAction` → `POST /v1/stores` → `/dashboard/<id>/settings?created=1`. 409 slug → field error "This slug is already taken."                                                                                                                                                                                                      |
| `/dashboard/[storeId]/settings`             | Store settings: name, description, support email, accent colour (picker + hex text), slug (editable until the store's first publication, read-only afterwards); status actions matching the API's allowed arcs (draft → Publish / Archive, published → Unpublish / Archive, archived → Restore as draft); public URL, `publishedAt`, role. Non-UUID id or a store the API hides (other tenant) → 404; `member` role → read-only    |
| `/dashboard/[storeId]/products`             | Merchant catalogue (`GET /v1/stores/:id/products`): title, slug, status pill, price, verified-file count, keyset pagination (`?cursor=`), banners from `?created=1` / `?saved=1` / `?error=<code>`; exported empty state. Non-UUID id or another tenant's store → 404; `member` role → read-only                                                                                                                                   |
| `/dashboard/[storeId]/products/new`         | New product form (title, slug pre-filled from the title until edited, decimal price converted with the **store's** currency exponent, plain-text description) → `createProductAction` → `POST /v1/stores/:id/products` → `/dashboard/<id>/products/<productId>?created=1`                                                                                                                                                          |
| `/dashboard/[storeId]/products/[productId]` | Product edit page: fields, Publish / Unpublish / Archive / Restore as draft (the API's allowed arcs only), and the file panel — upload (`upload-intent` → `PUT intent.url` → `complete`), per-version `pending` / `verified` / `quarantined` state with the quarantine reason, remove for `pending` / `quarantined`. Publishing without a verified file is the API's 422 → `?error=needs_asset` banner. **No download affordance** |
| `/dashboard/[storeId]/orders`               | Merchant order list (`GET /v1/stores/:id/orders`): order id, status pill, total, created date, link to each order's detail page                                                                                                                                                                                                                                                                                                    |
| `/dashboard/[storeId]/orders/[orderId]`     | Merchant order detail (M4): payment/fulfilment status, line items, and — for a `payment_exception` order — the resolve-exception action; for a settled order the refund action (revokes entitlements)                                                                                                                                                                                                                              |
| `/s/[slug]`                                 | Public storefront for a **published** store (`GET /v1/public/stores/:slug` + `/products`): name, description, accent colour as `--store-accent`, the published catalogue grid, cart link, support `mailto:` when set, `<link rel="canonical">`. Draft / archived / unknown → 404. Rendered dynamically                                                                                                                             |
| `/s/[slug]/products/[productSlug]`          | Public product page: title, plain-text description, price, the asset list as **name / size / type text only**, "Add to cart". Draft, archived and unknown products share one 404. The M2 acceptance point: nothing here is a file address                                                                                                                                                                                          |
| `/s/[slug]/cart`                            | Cart from the `vc_cart` cookie, priced by `POST /v1/public/stores/:slug/cart/quote` on every render (quantities and slugs are all the cookie holds). Quantity / remove are server actions; "Checkout" now links to the real M3 checkout page below                                                                                                                                                                                 |
| `/s/[slug]/checkout`                        | Buyer checkout (M3): server-priced invoice against the chosen `PaymentAdapter` (`fake` by default locally), reads the same `vc_cart` cookie                                                                                                                                                                                                                                                                                        |
| `/s/[slug]/orders/[orderId]`                | Buyer order-status page (M3/M4): payment state, and once settled, the downloads section linking to each entitled asset's freshly-minted `/downloads/[token]` link                                                                                                                                                                                                                                                                  |
| `/downloads/[token]`                        | Single-use signed download (M4): streams the asset through the API's `GET /v1/public/downloads/:token` if the token is live and unused; otherwise an "expired or already used" message. Never probes the route on page load — only the explicit click redeems it                                                                                                                                                                   |
| `/admin`                                    | Static placeholder: "arrives in M6 (pilot hardening milestone)" — no milestone ties the platform support view to a row in the plan's own table, and M4 shipped without building it                                                                                                                                                                                                                                                 |
| `/api/*`                                    | The Fastify API (`apps/api/routes.md`): `/api/health`, `/api/ready`, `/api/v1/...`                                                                                                                                                                                                                                                                                                                                                 |
| `/dev/hushh-pay`                            | DEVELOPER PREVIEW of the "Pay with Hushh" island; 404 unless local                                                                                                                                                                                                                                                                                                                                                                 |

Sign-out is a POST-only server action (`app/logout/actions.ts`); there is no GET page at `/logout`.
Account pages (profile, password reset) are not registered yet and fall through to `not-found.tsx`.
`MERCHANT_NAV` carries no Products entry because that nav is store-agnostic (it has no store id).
The catalogue is therefore reached from a store — today only by URL or from a product breadcrumb;
adding a Products link to the store settings page and to each store row is an open follow-up.

Store pages are built from `lib/stores/*` (pure, unit tested): `currencies.ts` (the short list
offered by the form, `USD` default), `status.ts` (labels, `Badge` variants, the actions offered per
status — the API's allowed transitions only, so an archived store is restored to draft rather than
published directly — and `canManageStore`), `form.ts` (FormData → `createStoreBodySchema` /
`updateStoreBodySchema` input: `''` → `null` for description and support email, accent colour
normalised to `#rrggbb`, slug sent only while `canEditSlug` holds, i.e. while `publishedAt` is
`null`: the address is fixed by the first publication, not by the current status, so a store that
was published and unpublished keeps it) and `routes.ts` (paths, `?created=1` / `?saved=1` / `?error=<code>`
flags, UUID and slug parameter checks, `publicStoreUrl`). Components: `store-list.tsx`,
`store-status-pill.tsx` (stores are not covered by `StatusPill` in `@veilcommerce/ui`),
`store-forms.tsx` (client: `NewStoreForm`, `StoreSettingsForm`, `AccentColorField`) and
`store-status-actions.tsx`. Server actions: `app/dashboard/stores/new/actions.ts`
(`createStoreAction`) and `app/dashboard/[storeId]/settings/actions.ts` (`updateAction`,
`publishAction`, `unpublishAction`, `archiveAction`).

Catalogue pages follow the same shape from `lib/products/*` and `lib/cart/*` (pure, unit tested):
`form.ts` (FormData → `createProductBodySchema` / `updateProductBodySchema` input, the slug
suggestion that may legitimately be empty because `slugify` can fall under the 3-character minimum,
and `canEditProductSlug`), `price.ts` (decimal text → minor units with the **store's** currency
exponent, never a float), `status.ts` (labels, `Badge` variants and the transitions offered per
status), `assets.ts` (byte formatting, the per-product file summary, the quarantine reason
sentences), `upload.ts` (the content-type declaration, both size ceilings and every failure
sentence), `routes.ts` (paths plus the `?created=1` / `?saved=1` / `?error=<code>` flags) and
`cart/cookie.ts` (the `vc_cart` codec: it refuses anything `cartCookieSchema` would reject and
merges duplicate lines, because `computeCartTotal` rejects them). Components: `product-list.tsx`
(+ `ProductListEmpty`), `product-forms.tsx`, `product-status-pill.tsx` (+ `AssetStatePill`),
`product-status-actions.tsx`, `asset-panel.tsx`, `asset-upload.tsx` (the one browser island that
calls the API directly), `storefront-product-grid.tsx`, `storefront-product-detail.tsx`,
`storefront-cart.tsx` and `add-to-cart.tsx`.

Prices, sizes and totals are integers end to end: `priceMinor` and `sizeBytes` cross the wire as
decimal **strings** of minor units / bytes because the columns are `bigint`, and the shared zod
schemas transform them into `bigint` — so a parsed body must never be handed to `JSON.stringify`.

## Commands

Run from the repo root (`pnpm --filter @veilcommerce/web <script>`) or from this directory.

| Script            | Purpose                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------- |
| `pnpm dev`        | `next dev` on <http://localhost:3000> (the API is served at `/api/*` by the same process) |
| `pnpm build`      | `next build` (memory heavy, ~2 GB; run alone)                                             |
| `pnpm start`      | Serve the production build on port 3000                                                   |
| `pnpm typecheck`  | `tsc --noEmit`                                                                            |
| `pnpm lint`       | `eslint .` (root flat config)                                                             |
| `pnpm test`       | Vitest unit tests (`lib/**/*.test.ts`)                                                    |
| `pnpm e2e`        | Playwright smoke tests in `e2e/` (see below)                                              |
| `pnpm hushh:sync` | Build + publish the Hushh island to `public/hushh/` (also runs as `predev` / `prebuild`)  |

Note on pnpm 12: `pnpm run` may auto-install when a manifest drifts from the lockfile. During
concurrent work prefer the binaries directly (`./node_modules/.bin/tsc -p tsconfig.json --noEmit`).

### End-to-end tests

```sh
pnpm --filter @veilcommerce/web exec playwright install chromium   # once
cp .env.example .env                                                # repo root, if missing
docker compose -f infra/docker-compose.yml up -d postgres && pnpm db:migrate   # the API needs Postgres
pnpm test:e2e                                                       # from repo root
```

Locally `playwright.config.ts` reuses a running `pnpm dev` or starts one; with `CI=true` it runs
`pnpm build && pnpm start` first. The specs:

| Spec                   | What it proves                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `smoke.spec.ts`        | Landing (pre-alpha badge, trust boundary, the roadmap's real milestone statuses), the pricing hypothesis label, `/register` and `/login` forms, `/dashboard` → `/login?next=%2Fdashboard`, the `/admin` placeholder, the security headers                                                                                                                             |
| `m1-tenancy.spec.ts`   | Register → create → publish → public storefront, a second merchant seeing none of it, sign-out and sign-in (M1 gate)                                                                                                                                                                                                                                                  |
| `m2-catalogue.spec.ts` | **The M2 gate:** a merchant uploads a PDF and publishes; an anonymous buyer in a fresh context sees the product but no attribute, URL or inline script in the DOM addresses the bytes; the cart total is the server's                                                                                                                                                 |
| `m2-tenancy.spec.ts`   | A second merchant reaches none of the first's catalogue — dashboard list, direct product URL, and the `/api/*` routes the browser itself can call — always 404-shaped, never 403, never a partial render                                                                                                                                                              |
| `m3-checkout.spec.ts`  | **The M3 gate:** a buyer checks out with the `fake` adapter, the invoice settles, the order status page reflects it; invalid/duplicate webhooks and incorrect amounts cannot fulfill. M4's delivery/download gate is instead proved against a real Postgres in `apps/api/src/fulfillment.integration.test.ts` and `apps/worker/src/jobs/delivery.integration.test.ts` |
| `hushh-pay.spec.ts`    | The `/dev/hushh-pay` island loads and reaches "No Midnight wallet detected" (needs the Compact toolchain, see below)                                                                                                                                                                                                                                                  |

`m2-catalogue.spec.ts` uploads `e2e/fixtures/sample-product.pdf` (a real 607-byte PDF) through the
real upload component and `e2e/fixtures/disguised-executable.pdf` (an ELF header named `.pdf`) to
prove the quarantine path, so it needs a working storage driver: with the default
`STORAGE_DRIVER=fs`, `STORAGE_SINK_SECRET` must be set (32+ characters) or every asset route
answers `503` and the spec fails with "File storage is not configured". It also needs the browser to
reach the API **same-origin**, i.e. `NEXT_PUBLIC_API_BASE_URL` unset, because the upload island is
the first browser-side API caller: pointed at another origin it would post to a host that is not
running during the test.

The Playwright job in CI is `continue-on-error: true` until M6, so a property asserted only here is
**not enforced**. Every M2 gate property is therefore asserted a second time against a real Postgres
in `apps/api` (`products.integration.test.ts`, `assets.integration.test.ts`,
`public-catalog.integration.test.ts`) and in `packages/db`'s integration suite.

**Every page that calls the API needs Postgres**, including `/login` and `/register`: the
in-process Fastify instance — with its pool and its restricted-login check — is built before the
first page that calls it can render, so without a reachable `DATABASE_URL` those pages are error
pages (the session lookup only falls open to "signed out" on a 401; a 503 throws). The one thing
that answers without a database is `GET`/`HEAD /api/health`, which the route handler serves
statically. The tenancy flow (register → store → publish → public page) lives in
`e2e/m1-tenancy.spec.ts`, and the catalogue flows in the two `m2-*` specs; all of them need the same
migrated database.

## The API bridge (`app/api/[[...path]]/route.ts`, ADR-0010)

The same Fastify instance that `apps/api` runs standalone is built **in-process** here:

- `lib/api/instance.ts`: one module-level cached `buildServer({ env: loadApiEnv(...) })` promise
  per process (one Postgres pool, max 3 on Vercel). A failed build is logged once (redacted) and
  the cache is cleared so the next request retries. `lib/api/env.ts` fills `APP_ENV` /
  `APP_BASE_URL` from the Vercel deployment when the project did not set them; nothing is a
  placeholder.
- `lib/api/bridge.ts` (pure, unit tested): Web `Request` → `app.inject()` options (strip `/api`,
  keep the query string, drop hop-by-hop and every `x-veil-*` header, body only for methods that
  have one) and the reply → Web `Response` (every `set-cookie` appended separately, no body for
  `HEAD`). `trustedClientIp` passes the client IP as `remoteAddress` when `VERCEL=1` (platform-set
  `x-forwarded-for` / `x-real-ip`) or when the API env `TRUST_PROXY` names a trusted hop
  (`trustsForwardedFor`); otherwise the header may come from anyone and is ignored, and Fastify
  sees light-my-request's default peer — **a self-hosted deployment behind a proxy must set
  `TRUST_PROXY`, or every client shares one rate-limit bucket**.
- `route.ts`: `runtime = 'nodejs'`, `dynamic = 'force-dynamic'`, `maxDuration = 30`; answers
  `503 { error: { code: 'UPSTREAM_UNAVAILABLE', message: 'API unavailable', requestId } }` when
  the instance cannot be built.
- Next's security headers win over helmet's same-named headers on `/api/*` (accepted).

Server components and server actions never fetch their own deployment over HTTP (preview
deployments sit behind Vercel Authentication). They use `lib/api/server.ts`:

- `apiCall<T>(path, { method?, body?, headers? })` → `ApiResult<T>` (`{ ok, status, data |
error, setCookies }`): injects into the cached instance with the incoming `cookie` header and
  `content-type: application/json` when a body is given. It forwards the browser's own `origin`
  and `sec-fetch-site` so the CSRF guard judges the real initiator (a server action always arrives
  same-origin; a forged cross-site post is refused), falling back to `origin: APP_BASE_URL` only
  when the request carried neither header. It also passes the trusted client IP as `remoteAddress`
  using the same `trustedClientIp` rule as the public bridge, so rate limits are keyed per visitor
  — without it every visitor on a function instance would share one bucket and a handful of page
  loads would rate-limit the whole deployment.
- `applySetCookies(setCookies)` / `parseSetCookie(header)`: copy the reply's `Set-Cookie` headers
  (including the `Max-Age=0` logout form) into Next's `cookies()`. Server actions only.
- `lib/session.ts`: `getCurrentUser()` (React `cache`, `GET /v1/auth/me`, `null` on 401),
  `requireUser(nextPath?)` (redirect to `/login?next=...`), `safeNextPath(value)` (same-origin
  relative paths only; never `//host` or absolute URLs).
- `lib/api/client.ts`: `apiBasePath()` = `NEXT_PUBLIC_API_BASE_URL ?? '/api'` for browser code.
  M1 has none; it exists for M2 islands.

Forms: `lib/forms.ts` (`FormState`, zod / API envelope → field errors) + `components/auth-forms.tsx`
(`useActionState`) + `app/**/actions.ts` (`'use server'`; validate with the shared zod schema, call
the API, `applySetCookies`, `redirect`).

## Environment

Public variables are read **only as `NEXT_PUBLIC_*`** and validated through `loadPublicEnv` from
`@veilcommerce/config` (`lib/public-env.ts`). The API route handler additionally needs the
server-side **API env** (`loadApiEnv`, M1 design §2) at runtime; it is never imported by client code.

| Variable                                            | Example (from `.env.example`)                                                                                                                                                |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_APP_ENV`                               | `local` (required)                                                                                                                                                           |
| `NEXT_PUBLIC_APP_BASE_URL`                          | `http://localhost:3000` (required)                                                                                                                                           |
| `NEXT_PUBLIC_API_BASE_URL`                          | **optional**; absent = same-origin `/api`. Set only for a standalone API on another origin — browser islands such as the asset upload rely on being same-origin (CSRF guard) |
| `NEXT_PUBLIC_SUPABASE_URL`                          | optional; reserved for a future Supabase identity provider (ADR-0011)                                                                                                        |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`                     | optional; reserved (ADR-0011)                                                                                                                                                |
| `NEXT_PUBLIC_MIDNIGHT_NETWORK_ID`                   | `undeployed` (never mainnet)                                                                                                                                                 |
| `NEXT_PUBLIC_MIDNIGHT_CONTRACT_ADDRESS`             | empty until M5                                                                                                                                                               |
| `NEXT_PUBLIC_HUSHH_NETWORK`                         | `undeployed` (or `preprod`; never mainnet, never preview)                                                                                                                    |
| `NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE`                  | `/hushh/zk`                                                                                                                                                                  |
| `DATABASE_URL`                                      | **required at runtime** by the API function (the restricted `veilcommerce_api` login outside local)                                                                          |
| `TRUST_PROXY`                                       | API env; `true` or a list of proxy IPs / CIDRs. Required when self-hosting behind a proxy (see above)                                                                        |
| `STORAGE_DRIVER`                                    | API env (ADR-0012); `fs` by default. `memory`/`fs` are refused unless `APP_ENV=local` or `NODE_ENV=test`                                                                     |
| `STORAGE_SINK_SECRET`                               | API env, **required by `fs`/`memory`** (32+ chars): the HMAC key for `PUT /v1/uploads/:token`. Without it the asset routes answer 503                                        |
| `APP_BASE_URL`, `APP_ENV`, `SESSION_TTL_HOURS`, ... | API env (M1 design §2); on Vercel `APP_BASE_URL` / `APP_ENV` are derived from the deployment when unset                                                                      |

`next.config.ts` loads the **repo-root `.env`** (Node's built-in `process.loadEnvFile`) before
Next inlines `NEXT_PUBLIC_*`, so one env file serves every app, and the API handler reads
`DATABASE_URL` from the same `process.env` in `next dev` / `next start`. Next's usual
`apps/web/.env*` files still work as local overrides — including `apps/web/.env.local`, which
`vercel link` writes (gitignored by the `.env*` rule here; it holds only `VERCEL_OIDC_TOKEN`).
Reproducing a Vercel-style build locally — no env file at all — therefore means moving **both**
that file and the repo-root `.env` aside. A missing or invalid public variable fails
`next build` / `next dev` with every problem listed; a missing or invalid API variable makes
`/api/*` answer 503 (and is logged, redacted) without breaking the rest of the site. A mainnet
network id is refused unconditionally.

**Vercel:** no `.env` exists there, so `next.config.ts` (`lib/vercel-env.ts`) derives
`NEXT_PUBLIC_APP_BASE_URL` from the deployment URL and defaults `NEXT_PUBLIC_APP_ENV` / `APP_ENV`
to `sandbox`; project-level variables win. The function does not execute `next.config.ts`, so the
API env comes from project variables (`DATABASE_URL` is the only required one; `lib/api/env.ts`
derives the rest). The project's **Root Directory must be `apps/web`**; without it Vercel runs
the root `turbo run build`, fails on the Compact compiler and serves a `404 DEPLOYMENT_NOT_FOUND`
page (the root `vercel.json` now fails fast with a message instead). Vercel picks `pnpm@12.4.2`
from `packageManager` by itself; `vercel.json` here only sets the framework and `pnpm run build`.
The Hushh island is skipped there with a warning because Vercel has no Compact compiler. Node
runtime 22.x. Full procedure: `docs/RUNBOOK.md` §10.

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
- Forms: `FormField` + `Input`/`Select` + `Button type="submit"`; server actions validate with the
  shared zod schemas from `@veilcommerce/shared` before calling the API.
- Dark mode: `.dark` class on `<html>`, persisted in the `vc-theme` cookie and rendered on the
  server (`lib/theme.ts`, `components/theme-toggle.tsx`). No inline scripts.
- Security headers (`lib/security-headers.ts`): nosniff, frame denial, referrer policy,
  permissions policy, HSTS in production, `poweredByHeader: false`, and a
  **report-only** Content-Security-Policy. Enforcing CSP with nonces is M6 work.
- Labelling rule: every non-production or not-yet-implemented thing says so in text
  (`components/labels.tsx`, `Badge variant="testnet" | "simulation"`).
- Merchant-authored content (product titles, descriptions, file names) is **plain text**, rendered
  through JSX text nodes and never `dangerouslySetInnerHTML` or an attribute a browser can navigate
  (THREAT_MODEL T14; CSP is still report-only, so there is no backstop).
- No `revalidatePath` / `revalidateTag` anywhere: every page is dynamic because `apiCall` awaits
  `headers()`, and outcomes travel in redirect query flags. Adding caching breaks that silently.
- Copy rule (plan section 7): payments settle with the merchant's provider; Midnight carries
  purchase entitlements only. Never claim anonymity or private payments.
