# @veilcommerce/api route contract

Source of truth: BUILD_MVP_PLAN.md section 5 ("API surface (versioned `/v1`)"). This file lists
what the API **will** expose and what it exposes **today**. Anything not marked "M0 (live)"
currently answers with the standard `404 NOT_FOUND` envelope; no route pretends to work.

## Conventions (apply to every route, including the ones below)

- Base path `/v1`. Breaking changes get a new prefix; `/v1` stays frozen once M1 ships.
- Request/response bodies are validated at runtime with Zod schemas (fastify-type-provider-zod).
  Invalid input yields `400 VALIDATION_FAILED` with `details.issues[]`.
- Error envelope: `{ "error": { "code", "message", "requestId", "details"? } }`. Codes are the
  `ERROR_CODES` table in `@veilcommerce/shared`; each code maps to exactly one HTTP status.
- Every response carries `x-request-id`; send one upstream (`[A-Za-z0-9._-]{1,128}`) to correlate.
- Rate limits: global 120 req/min per client IP with `x-ratelimit-*` headers; webhooks use the
  stricter per-route policy in `src/routes/v1/webhooks.ts`. 429 => `RATE_LIMITED` + `retry-after`.
- Mutations that create money-relevant state (`POST /checkout`, payment accounts) require an
  `Idempotency-Key` header; replays with a different payload => `409 IDEMPOTENCY_CONFLICT`.
- List endpoints paginate with `?cursor=&limit=` (max 100) and return `{ items, nextCursor }`.
- Tenant scope is derived from the verified Supabase identity server-side. `storeId` in a body is
  never trusted; mismatches => `403 TENANT_SCOPE_VIOLATION`.
- CORS allows exactly `APP_BASE_URL`. Webhooks are server-to-server and ignore CORS.

## Infrastructure routes (M0, live)

| Method/path    | Purpose                                                                   |
| -------------- | ------------------------------------------------------------------------- |
| `GET /health`  | Liveness. Never touches dependencies.                                     |
| `GET /ready`   | Readiness: PostgreSQL + Redis probes (2 s timeout each) + under-pressure. |
| `GET /v1/meta` | `{ version, environment, midnightNetworkId, simulation }`.                |

## Versioned surface (plan section 5) and the milestone that delivers it

| Method/path                                    | Purpose                                             | Milestone | Status                 |
| ---------------------------------------------- | --------------------------------------------------- | --------- | ---------------------- |
| `GET /v1/meta`                                 | Build / environment / simulation flag               | M0        | live                   |
| `POST /v1/stores`                              | Create tenant-scoped store                          | M1        | not implemented (404)  |
| `PATCH /v1/stores/:id`                         | Branding and publish settings                       | M1        | not implemented (404)  |
| `GET /v1/public/stores/:slug`                  | Public catalogue (published stores/products only)   | M1        | not implemented (404)  |
| `POST /v1/stores/:id/products`                 | Create product                                      | M2        | not implemented (404)  |
| `PATCH /v1/stores/:id/products/:productId`     | Update product (draft/published/archived)           | M2        | not implemented (404)  |
| `POST /v1/stores/:id/assets/upload-intent`     | Authorized private upload (size/type limits)        | M2        | not implemented (404)  |
| `POST /v1/stores/:id/assets/:assetId/complete` | Validate completed upload, quarantine until scanned | M2        | not implemented (404)  |
| `POST /v1/stores/:id/payment-accounts`         | Configure merchant adapter (encrypted secret ref)   | M3        | not implemented (404)  |
| `POST /v1/checkout`                            | Server price snapshot + idempotent order/invoice    | M3        | not implemented (404)  |
| `GET /v1/orders/:publicToken`                  | Authorized order status (opaque token, not seq id)  | M3        | not implemented (404)  |
| `POST /v1/webhooks/:provider/:accountRef`      | Authenticate provider event on raw bytes            | M3        | scope only (see below) |
| `GET /v1/stores/:id/orders`                    | Scoped merchant orders (paginated)                  | M4        | not implemented (404)  |
| `POST /v1/entitlements/:id/download`           | Authorized short-lived signed URL                   | M4        | not implemented (404)  |
| `POST /v1/entitlements/:id/credential-claim`   | Verify entitlement + holder binding, enqueue issue  | M5        | not implemented (404)  |
| `POST /v1/credentials/challenge`               | One-time verification nonce                         | M5        | not implemented (404)  |
| `POST /v1/credentials/verify`                  | Validate proof against the current challenge        | M5        | not implemented (404)  |

### `/v1/webhooks/*` scope (registered in M0, handlers in M3)

The scope already replaces Fastify's JSON parser with a Buffer parser (`request.rawBody`, 512 KiB
limit) so signatures are verified on the exact bytes the provider sent (plan section 6, step 3).
The M3 handler must: resolve `(provider, accountRef)` to a payment account; call
`adapter.verifyWebhook(rawBody, headers, accountRef)`; insert the event id into `webhook_events`
(unique `provider, account, event_id`) before acknowledging; treat duplicates as no-ops; never
fulfil from a redirect or an unverified event.

## Not an API concern

Public/merchant pages (`/`, `/dashboard/...`, `/s/[slug]/...`, `/orders/[opaqueToken]`,
`/account/credentials`, `/admin`) are Next.js routes in `apps/web`; they call this API.
