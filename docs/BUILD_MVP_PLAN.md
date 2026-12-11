# VeilCommerce — MVP Build Plan

Version: 1.0 | 2026-12-10 | Status: Proposed, ready for implementation

## 1. Product definition

Build a Shopify-inspired, independent multi-tenant commerce SaaS where merchants create branded storefronts, sell digital products, receive crypto payments directly through supported merchant payment accounts, and issue privacy-preserving purchase entitlements using Midnight.

Initial users: digital creators, independent software developers and Web3 merchants. The initial test store can sell printable PDFs. Product-market fit is a hypothesis, not a verified finding. The name is provisional.

### Success scenario

A merchant registers, publishes a store, uploads a $5 PDF and connects a payment provider. A buyer visits the store, checks out without a required Midnight wallet, pays a sandbox USDC invoice, receives an authenticated download link, and optionally connects a Midnight wallet to obtain and prove a purchase entitlement. The merchant sees the order and settlement status. A second merchant cannot read or modify the first merchant's data.

### Priorities

- P0: Authentication, tenant isolation, multiple stores, branding, public storefronts, digital products, cart, checkout, one real sandbox USDC adapter, verified payments, delivery, order management, Midnight test-network purchase proofs, minimal platform administration.
- P1: BTC/Lightning adapter, analytics, subscriptions, refund automation where supported, custom domains, additional themes.
- P2: Physical products, logistics, inventory, Shopify app integration, app marketplace, drag-and-drop design, private wholesale pricing, loyalty.

Do not build a token, exchange, custody wallet, fiat conversion service, bridge, escrow or full Shopify clone for this MVP. No mainnet funds until provider onboarding, legal review and security gates pass.

## 2. Architecture and stack

- Next.js + React + TypeScript; Tailwind CSS and shadcn/ui for merchant UI and storefronts.
- Fastify API, PostgreSQL, Drizzle ORM, Supabase Auth; Redis/BullMQ for asynchronous jobs.
- Cloudflare R2 private bucket for digital assets; short-lived signed URLs after entitlement checks.
- pnpm workspaces + Turborepo, Node.js 22+, Vitest, Playwright, Docker Compose, GitHub Actions.
- Compact contracts, Midnight.js, DApp Connector API, Lace wallet, node/indexer/proof server. Verify package compatibility first. Official installation docs as of 2026-12-10 identify toolchain 0.37.0, language 0.29.0, runtime 0.22.0, Midnight.js 6.0.0 and proof server 9.0.2 as tested versions. Pin the validated tuple and lockfile; do not combine incompatible examples.
- USDC adapter: evaluate Coinbase Payment Acceptance or another approved merchant-direct provider. Provider access, sandbox capabilities, country eligibility, merchant onboarding and settlement destination must be confirmed, not assumed. Build a fake adapter for deterministic local tests, visibly labeled simulation. If the selected provider is unavailable, document and choose a supported alternative before declaring payment integration complete.
- P1 BTCPay Server Greenfield adapter for Bitcoin/Lightning; merchant-owned settlement configuration.
- Vercel for web, separate persistent Docker service for API/worker and Midnight services where required. No long-running proof jobs in a serverless request handler.

```mermaid
flowchart TD
  M[Merchant dashboard] --> API[Commerce API]
  B[Public storefront] --> API
  API --> DB[(PostgreSQL)]
  API --> OBJ[Private object storage]
  API --> PAY[Payment provider]
  PAY --> WH[Verified webhook endpoint]
  WH --> DB
  DB --> OUT[Transactional outbox]
  OUT --> W[Background worker]
  W --> DEL[Secure delivery / email]
  W --> ISS[Midnight issuer service]
  ISS --> MID[Compact contract / Midnight]
  B --> WAL[Optional Lace wallet / proof UI]
  WAL --> MID
```

The payment provider is the settlement authority. Midnight is an entitlement/privacy layer, not a bridge that hides external USDC/BTC transfers. Never claim an on-chain payment is private merely because a receipt is private.

## 3. Repository layout

```text
veilcommerce/
  apps/
    web/                  # landing, dashboard, store, checkout, account
    api/                  # Fastify REST API and webhook ingress
    worker/               # outbox consumer, delivery, credential jobs
    privacy-issuer/        # isolated issuer signing / chain transaction service
  packages/
    db/                   # schema, migrations, tenant-aware repositories
    commerce/             # pricing, checkout, order domain rules
    payments/             # interfaces, fake and USDC adapters
    midnight/             # generated bindings, wallet/provider configuration
    ui/                   # design system
    shared/               # validation, types, errors
    config/               # lint, tsconfig, env validation
  contracts/
    purchase-entitlement/ # Compact sources, compiler outputs, tests
  infra/
    docker-compose.yml
  docs/
    BUILD_MVP_PLAN.md
    ADRs/
    THREAT_MODEL.md
    RUNBOOK.md
  .github/workflows/ci.yml
  .env.example
  pnpm-workspace.yaml
  turbo.json
```

Root scripts: `pnpm dev`, `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm contracts:compile`, `pnpm contracts:test`. Implement scripts before advertising them. Never commit keys, wallet seeds or live provider tokens.

## 4. Data model

Use UUIDs, UTC timestamps, integer minor units for fiat prices, integer token base units or exact decimals for crypto amounts (no floating point), unique provider identifiers, scoped foreign keys and indexes. Store currency, token, network and payment expiry explicitly.

| Entity | Essential fields / constraints |
| --- | --- |
| users | id mapped to auth identity, email, created_at |
| organizations | id, name, owner_id |
| memberships | org_id, user_id, role; unique(org_id,user_id) |
| stores | id, org_id, globally unique slug, name, status, theme_json, currency |
| products | id, store_id, slug, title, description, price_minor, currency, status; unique(store_id,slug) |
| product_assets | id, store_id, product_id, private object key, version, hash, size |
| payment_accounts | id, store_id, provider, external merchant account ref, status, encrypted secret ref |
| orders | id, store_id, customer email encrypted where needed, total_minor, currency, status, created_at |
| order_items | order_id, store_id, product_id, asset_version, quantity, frozen title/price/currency |
| payment_attempts | order_id, provider, provider_invoice_id, amount, asset, network, status, expires_at; unique provider invoice |
| webhook_events | provider, account scope, event_id, payload digest, processed_at; unique(provider,account,event_id) |
| entitlements | order_item_id, owner binding, state, created_at, revoked_at |
| download_tokens | entitlement_id, token_hash, expiry, use_count, max_uses |
| privacy_credentials | entitlement_id, opaque commitment, contract reference, status, tx reference; no raw holder secret |
| outbox_jobs | event_id, type, dedupe_key, status, attempts, next_attempt_at |
| audit_events | store_id, actor_id, action, resource_id, timestamp, redacted metadata |

Tenant access: derive org/store permissions from verified server-side identity; never trust store_id in the client body. Scope queries, storage paths and worker jobs; enforce database RLS as defense in depth where applicable, and explicitly test API service roles that can bypass RLS. Public access only to published store/product metadata, never asset URLs or merchant account secrets. A cart belongs to one store; multi-merchant checkout is out of scope.

## 5. Functional requirements and routes

### Public / merchant
- `/`, `/pricing`, `/register`, `/login`: landing, registration and sign-in.
- `/dashboard`: store selector and onboarding status.
- `/dashboard/stores/new`: name, slug, currency, logo and publish.
- `/dashboard/[storeId]/products`: create/edit/archive, draft/published states, upload private files.
- `/dashboard/[storeId]/orders`: orders, payment states, delivery status, manual exception handling.
- `/dashboard/[storeId]/payments`: connect approved merchant account, test connection and show settlement configuration.
- `/dashboard/[storeId]/settings`: store branding, support contact and status.
- `/s/[slug]`, `/s/[slug]/products/[productSlug]`, `/s/[slug]/cart`, `/s/[slug]/checkout`: responsive storefront. Use path-based routing first; wildcard subdomains P1 after DNS and host validation.
- `/orders/[opaqueToken]`: authenticated/magic-link order access, delivery and optional receipt claim. No raw sequential order IDs as credentials.
- `/account/credentials`: connect wallet, claim/recover credential where supported, prove entitlement against a fresh challenge.
- `/admin`: restricted support view, merchant suspension, failed job monitoring; no unrestricted customer-data export.

### API surface (versioned `/v1`)

| Method/path | Purpose |
| --- | --- |
| POST /stores | Create tenant-scoped store |
| PATCH /stores/:id | Branding and publish settings |
| GET /public/stores/:slug | Public catalogue |
| POST /stores/:id/products | Create product |
| PATCH /stores/:id/products/:productId | Update product |
| POST /stores/:id/assets/upload-intent | Authorized private upload |
| POST /stores/:id/assets/:assetId/complete | Validate completed upload |
| POST /stores/:id/payment-accounts | Configure merchant adapter |
| POST /checkout | Server price snapshot and idempotent order/invoice |
| GET /orders/:publicToken | Authorized order status |
| POST /webhooks/:provider/:accountRef | Authenticate provider event |
| GET /stores/:id/orders | Scoped merchant orders |
| POST /entitlements/:id/download | Authorized short-lived URL |
| POST /entitlements/:id/credential-claim | Verify entitlement and holder binding |
| POST /credentials/challenge | Generate one-time verification nonce |
| POST /credentials/verify | Validate current proof and challenge |

Use runtime input schemas, standardized error codes, rate limits, pagination and idempotency keys. Uploads require file size/type limits, object ownership checks and malware scanning or quarantine before delivery.

## 6. Payment and fulfillment flow

1. Buyer submits cart and contact email; backend reads current product versions and computes total. Reject unpublished or mismatched store products.
2. Create immutable order snapshot and payment attempt using an idempotency key. Adapter requests merchant-scoped payment invoice with expected asset/network/amount and expiry. Persist provider ID; redirect to provider-hosted checkout or display verified instructions.
3. Webhook endpoint authenticates raw request with provider-specific signature, account scope and timestamp/replay controls. Store durable event id before acknowledging. Never use a frontend redirect as evidence of payment.
4. Fetch authoritative invoice/settlement state when appropriate. Check order/account, token, chain, final amount and sufficient confirmation/finality. Partial, excess, late, wrong-chain and duplicate payments enter a documented exception flow, not automatic fulfillment.
5. In one DB transaction, mark payment settled, create one entitlement per purchased item and insert outbox jobs. Worker retries with deterministic dedupe keys. Duplicate webhooks must not create extra entitlements, emails or charges; external delivery may be at-least-once, so use provider idempotency where available.
6. Deliver a magic link or authenticated order page. Download authorization checks current entitlement, creates short-lived signed URL; never make private R2 objects public. A downloaded file cannot be remotely recalled.
7. Optional Midnight credential claim is separate from order delivery; payment success does not depend on wallet installation or proof-server uptime.
8. Run reconciliation job for missed webhooks and stuck payment attempts; keep operator audit trail. Implement manual refund procedure; revoke future entitlement access only on confirmed refund/reversal, not merely refund request.

States: order `pending_payment -> paid -> fulfilled` (or `expired`, `cancelled`, `payment_exception`); refund transitions `refund_pending -> refunded` tracked separately from delivery. Payment `created -> pending -> settled` or `expired/failed/exception`; reconcile out-of-order provider events without regressing settled state. Credential `unclaimed -> issuing -> active -> revoked` or `issue_failed` with retry. Use explicit transition guards.

### Adapter contract (illustrative TypeScript, not provider SDK code)

```ts
interface PaymentAdapter {
  createInvoice(input: InvoiceInput, idempotencyKey: string): Promise<Invoice>;
  verifyWebhook(rawBody: Uint8Array, headers: Record<string, string>, accountRef: string): Promise<VerifiedEvent>;
  getInvoice(accountRef: string, invoiceId: string): Promise<InvoiceStatus>;
}
```

Provider adapters normalize states but keep raw sensitive payloads out of logs. The platform must not pool customer funds or store merchant spending keys. Production fees/billing are deferred pending legal and provider review.

## 7. Midnight purchase entitlement design

### Goal and trust boundary

Allow a buyer to prove a valid, unrevoked merchant-issued purchase entitlement for a product or scope without exposing their email, exact price, external payment transaction, or unrelated order history to the verifier. The merchant/payment service necessarily knows its own order. Public chain metadata, timing and issuer identity can still leak correlations. Do not claim anonymity, invisible payments or trustless cross-chain settlement.

The authorized issuer attests only after verified settlement and entitlement ownership checks. The contract cannot independently verify an external USDC payment in this MVP. Document issuer trust, key rotation, abuse and revocation policies. One platform issuer with explicit merchant scope is acceptable in the pilot; merchant-controlled issuers are future work.

### Contract specification (design, not compiled Compact code)

- `initialize`: configure authorized issuer/admin and version/domain.
- `issue(commitment, issuanceId, issuer authorization)`: accept unique opaque commitment for a valid entitlement, reject unauthorized issuer and duplicate issuance. No order IDs, emails, amounts, SKU strings or payment hashes on public ledger.
- `revoke(commitment or revocation handle, issuer authorization)`: remove/invalidate eligibility, reject unauthorized updates. Assess linkability and public state design in spike.
- `proveEntitlement`: establish knowledge of private opening and holder secret for a currently active commitment; bind proof to permitted product scope, intended verifier and fresh challenge. Prevent replay and check current state/revocation at verification time. Prefer local proof verification if supported; if using a state-changing transaction, account for cost, confirmation, public metadata and nonce storage.

Commitment conceptual encoding: domain-separated hash of version, random high-entropy salt, holder secret/commitment, merchant/product scope and unique entitlement identifier. Use Compact-supported cryptographic primitives and canonical encodings, not ad hoc string concatenation. Never hash low-entropy emails or SKUs alone. Holder secret stays in buyer-controlled private state. Server receives commitment and proof of possession, not raw secret; issuer must verify claim belongs to settled order and bind to selected holder. Protect claim token from replay and define backup/recovery tradeoff (lost secrets may need authenticated revocation/reissue).

### Implementation spike / blockers

- Compile and test official hello-world on local Docker network, then a minimal issuer-gated commitment contract. Configure wallet, indexer, node and proof server using official tested versions. Verify Next.js connector or isolate a small client-only wallet UI if WASM bundling fails.
- Validate actual supported commitment/set membership primitives, caller authentication, private witnesses, challenge binding, proof verification and revocation semantics using official docs. Select tested implementation; no fictional SDK methods or contracts.
- If arbitrary off-chain proofs are not supported with the selected stack, implement a documented supported transaction/circuit-based verification flow and clearly describe remaining privacy/leakage limits. If holder binding or revocation cannot be demonstrated, do not market the credential as secure or finished.
- Deploy to local Devnet first, then supported public test environment (e.g. Preprod) after verifying endpoints and compatible versions. Record contract address, network, source commit, compiler artifacts, deployment instructions and transaction evidence. Mainnet is out of scope.
- Keep issuer keys in isolated secret management; fund fee wallet on test network, restrict signing, rotate keys, cap retries, reconcile uncertain submissions by commitment before resubmitting. Browser wallet connection and issuer wallet are separate.

Contract tests: unauthorized issue/revoke, duplicate issuance, invalid opening, wrong holder/scope, replayed challenge, stale proof, revoked credential, private values not publicly emitted, issuer rotation, recovery/reissue behavior. Include integration proof using actual network/toolchain, not just mocks.

## 8. Implementation milestones

Indicative sequence for a solo developer, not guaranteed dates. Finish each milestone's acceptance gate before expanding scope. Run M0 privacy/provider spikes early to reduce risk.

| Milestone | Work | Acceptance gate |
| --- | --- | --- |
| M0 — Foundation & spikes | Bootstrap repo, env schema, Compose DB/Redis, CI, migrations, seed, design system. Run Compact hello-world and provider onboarding/sandbox checks. | Fresh clone starts; CI green; real local Compact test runs; provider access decision documented. |
| M1 — Multi-tenancy | Auth, organizations/memberships, stores, slug uniqueness, merchant layout and public publishing. | Two merchant accounts cannot access each other's data; draft store hidden; published store accessible. |
| M2 — Product & storefront | CRUD, private file upload/quarantine, responsive product pages, cart, exact pricing and asset versions. | Merchant uploads a PDF and publishes; public buyer sees product but cannot download without purchase. |
| M3 — Checkout | Adapter interface, fake adapter, USDC sandbox integration, server pricing, invoice lifecycle, signed webhooks, reconciliation. | Real sandbox payment settles; invalid/duplicate webhooks and incorrect amounts cannot fulfill. |
| M4 — Delivery & operations | Entitlements, outbox worker, magic links, signed downloads, email, order dashboard, exception/refund procedure. | Settled order delivers once logically; failure/retry and expired/unauthorized links tested. |
| M5 — Midnight privacy | Issuer authorization, commitments, wallet connection, claim, prove, revoke, local+public test deployment. | Real proof verifies for right holder/scope, fails for wrong/revoked/replayed claims; public ledger omits specified sensitive values. |
| M6 — Pilot hardening | Security review, rate limits, backups, observability, docs, demo store, merchant usability tests. | End-to-end Playwright test, deployment/runbook, recovery drill, pilot approval. |

Suggested timeboxing: M0 2–4 days; M1–M2 1–2 weeks; M3–M4 1–2 weeks; M5 1–2 weeks subject to spike; M6 1 week. Market interviews run in parallel. These are planning estimates, not delivery promises.

## 9. Security, privacy and operations

- Enforce tenant isolation on reads, writes, assets, provider credentials, worker jobs and admin operations. Verify IDOR, role escalation and host spoofing tests.
- TLS, secure cookie settings, CSRF protection for cookie-auth mutations, content security policy, webhook signature validation and rate limits. Sanitize merchant HTML; no arbitrary JavaScript themes in MVP.
- Encrypt provider secrets, restrict service roles, redact logs, apply retention/deletion policies, back up database and test restore. Keep PII off public chains; commitments may still be personal data depending on context. Document data controller/processor responsibilities.
- Private object storage, upload quarantine, least-privilege service credentials and limited-lifetime links. Avoid storing secrets in browser logs or analytics.
- Monitor payment reconciliation lag, webhook failures, queue age, failed credential jobs, checkout completion and delivery time. Alert on repeated signing failures. Track audit events without copying sensitive payloads.
- Before production: assess Kenya and other relevant jurisdictions, merchant onboarding, sanctions/AML obligations where applicable, consumer protection, taxes, refunds, privacy law and provider terms. Non-custodial design is not a legal exemption. Obtain qualified review.

## 10. Testing / release checklist

- Unit: amount rounding, cart totals, state machine, adapter verification, commitment encoding.
- Integration: real PostgreSQL tenant scoping, R2-compatible private assets, fake provider retries, USDC sandbox webhook, reconciliation, outbox and email delivery.
- Contract: compile, local network test and actual test-network issuance/proof/revocation. Verify ledger contents against disclosure policy.
- E2E: merchant signup -> publish store -> buyer purchases -> settled -> authorized download -> optional credential proof -> merchant sees order. Run two-tenant adversarial tests and proof-server outage test.
- Release: CI lint/typecheck/tests/build, reproducible migrations, `.env.example`, seed/demo data, backup/restore runbook, monitoring, secure configuration, known limitations documented. No mock payment or proof presented as real. Testnet-only until approval.

## 11. Environment configuration

Example names (not actual secrets): `DATABASE_URL`, `REDIS_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (server only), `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `PAYMENT_PROVIDER`, `PAYMENT_API_KEY`, `PAYMENT_WEBHOOK_SECRET`, `APP_BASE_URL`, `EMAIL_API_KEY`, `MIDNIGHT_NETWORK_ID`, `MIDNIGHT_NODE_URL`, `MIDNIGHT_INDEXER_URL`, `MIDNIGHT_PROOF_SERVER_URL`, `MIDNIGHT_CONTRACT_ADDRESS`, `ISSUER_SECRET_REF`. Multi-merchant production credentials belong in per-account secret storage, not one global provider key. Validate all configuration at startup; separate local/sandbox/production environments and prevent accidental mainnet payment/contract calls.

## 12. Pilot and product-market fit

Use a real printable-PDF store as initial dogfood. Interview 20 merchants: payment access, fees, international checkout, delivery, privacy pain, alternatives, willingness to pay. Ask about prior behavior rather than only hypothetical interest. Target 10 pilot stores, 100 genuine purchases after production approval, 5 paying/willing-to-pay merchants and documented evidence of a concrete privacy use case. Track signup-to-publish conversion, active stores, checkout completion, repeat sales, time to first sale and credential claim/verification rate. Separate test payments from actual commercial transactions. Pricing hypothesis: free tier with transaction fee, $9 growth and $29 business subscription; do not implement billing before testing demand. If buyers rarely need credentials, test private software licence verification or merchant B2B pricing before expanding store features.

## 13. Instructions for the coding agent

Read this plan before writing code. Work one milestone at a time; begin only with M0. Inspect existing repository before changes. Record decisions in ADRs and do not overwrite unrelated files. Use official provider and Midnight docs and version-compatible SDK examples; do not invent APIs. Implement small, testable changes, run relevant checks, and report files changed, test results, unresolved blockers and next tasks. Label simulations. Do not proceed to mainnet or create paid infrastructure without explicit authorization. Do not silently change scope or compromise tenant isolation to make a demo work. After M0, stop and report the payment-provider and Midnight feasibility findings before proceeding.

## 14. References and decisions

- Midnight installation / tested versions: https://docs.midnight.network/getting-started/installation
- Local contract quickstart: https://docs.midnight.network/getting-started/hello-world
- SDKs: https://docs.midnight.network/sdks
- Wallet in Node service: https://docs.midnight.network/guides/node-server-wallet
- Network, contract security, private state and Next.js wallet guides: https://docs.midnight.network/guides
- Coinbase payment acceptance candidate: https://docs.cdp.coinbase.com/api-reference/payment-acceptance/overview
- BTCPay integration: https://docs.btcpayserver.org/CustomIntegration/
- Shopify reference product: https://www.shopify.com/online
- BESSER academic review framework adapted for market assessment: https://github.com/BESSER-PEARL/research-agent-skills

Decisions proposed without explicit confirmation: independent SaaS rather than Shopify app; digital-only MVP; USDC-first; path-based stores before subdomains; optional Midnight wallet; issuer-attested purchase proofs rather than private settlement; Fastify/Drizzle/pnpm stack. No live provider account, repository, contract or deployment was created by this planning task. The provider and exact proof implementation remain feasibility gates.
