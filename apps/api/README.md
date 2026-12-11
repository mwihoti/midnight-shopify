# @veilcommerce/api

Fastify 5 REST API and webhook ingress for VeilCommerce. **Milestone M0**: a production-shaped
server with no business routes. See [routes.md](./routes.md) for what exists today versus the
M1-M5 contract.

## What the skeleton does

- **Fail-fast configuration**: `buildServer()` validates the environment through
  `@veilcommerce/config` `loadServerEnv()`. Every problem is reported in one message; a mainnet
  network id is refused unconditionally and live payment settings are refused outside an armed
  production deployment.
- **Logging**: pino with redaction of `authorization`, `cookie`, `x-api-key`, `set-cookie`, and
  any `secret`/`password`/`token`/`apiKey` field. `pino-pretty` only when `NODE_ENV!=production`
  and stdout is a TTY. The effective configuration is logged once with server-only keys redacted.
- **Request ids**: `x-request-id` is echoed when well-formed (`[A-Za-z0-9._-]{1,128}`), otherwise
  a UUID is minted. Every error envelope carries it.
- **Hardening**: `@fastify/helmet`, `@fastify/cors` (only `APP_BASE_URL`), `@fastify/rate-limit`
  (120/min global, headers on; unknown routes are limited too), `@fastify/under-pressure`
  (event-loop delay/utilisation), `@fastify/sensible`.
- **Proxy trust is explicit**: Fastify `trustProxy` is driven by `TRUST_PROXY` (`false` default,
  `true`, or a comma-separated list of IPs/CIDRs). With the default, `request.ip` is the socket peer
  and `X-Forwarded-For` is ignored, so a client that reaches the API directly cannot rotate the
  header to dodge the rate limiter or poison logs (THREAT_MODEL T16/T19). Set a CIDR list behind a
  real reverse proxy; the tests prove both behaviours.
- **Runtime schemas**: `fastify-type-provider-zod` 7 with Zod 4 as validator and serializer
  compilers. Fastify's default Ajv path is bypassed; route `schema` objects are Zod schemas and
  handlers are typed from them (`FastifyPluginAsyncZod`).
- **Error envelope**: `{ error: { code, message, requestId, details? } }` using
  `@veilcommerce/shared` `AppError`/`ERROR_CODES`. Zod validation errors become
  `400 VALIDATION_FAILED` with `details.issues`; framework errors (404/413/415/429, sensible
  `httpErrors`) are mapped to stable codes; anything else is an opaque `500 INTERNAL`. Stack
  traces are never serialized. Outside production, 5xx envelopes add `details.cause` (message
  only) to speed up local debugging.
- **Routes**: `GET /health` (liveness), `GET /ready` (PostgreSQL + Redis probes with a 2 s
  timeout each plus under-pressure state, 200/503 with per-dependency detail), `GET /v1/meta`
  (`{ version, environment, midnightNetworkId, simulation }`), and the `/v1/webhooks` scope
  which preserves raw bytes for signature verification (handlers arrive in M3).

## Running

```bash
cp .env.example .env            # repo root; placeholder values only
docker compose -f infra/docker-compose.yml up -d   # PostgreSQL + Redis (infra task)
pnpm --filter @veilcommerce/api dev                 # tsx watch, port API_PORT (4000)
curl -s localhost:4000/health
curl -s localhost:4000/ready | jq
curl -s localhost:4000/v1/meta
```

`src/index.ts` loads the repo-root `.env` (local only), builds the server, listens on
`${API_BIND_HOST}:${API_PORT}` and shuts down gracefully on SIGINT/SIGTERM (10 s drain, then exit 1).
`API_BIND_HOST` defaults to `127.0.0.1`, so a developer machine never exposes the API on the LAN or
on Docker bridge interfaces; a container or deployment sets `0.0.0.0` (or a private interface)
explicitly and the process logs a warning for any non-loopback bind.

Built artefact (what the M6 container will run):

```bash
pnpm --filter @veilcommerce/api build     # scripts/bundle-node-app.mjs -> dist/index.js (+ .map)
pnpm --filter @veilcommerce/api start     # node dist/index.js  (needs the build first)
```

`build` uses esbuild to inline the `@veilcommerce/*` libraries (consumed as TypeScript source
everywhere else) into one ESM file and leaves every third-party package external, so `dist/index.js`
runs under plain `node` with this package's declared `dependencies` only. A third-party package
imported through a workspace library but missing from this `package.json` fails the build with the
line to add (that is why `drizzle-orm` and `postgres`, used via `@veilcommerce/db`, are listed here).
CI boots the artefact and hits `/health` and `/ready` after building it.

## Scripts

| Script      | Command                                                         |
| ----------- | --------------------------------------------------------------- |
| `dev`       | `tsx watch src/index.ts`                                        |
| `build`     | `node ../../scripts/bundle-node-app.mjs` (esbuild, ESM, node22) |
| `start`     | `node dist/index.js` (run `build` first)                        |
| `typecheck` | `tsc -p tsconfig.json --noEmit`                                 |
| `lint`      | `eslint .`                                                      |
| `test`      | `vitest run`                                                    |

## Tests

`vitest` with `fastify.inject()`:

- `src/server.test.ts`: boots from `.env.example` placeholders; env failures aggregate paths and
  messages; mainnet refused; `/health` 200 + security headers + request id; rate-limit headers and
  a `RATE_LIMITED` 429 envelope; `X-Forwarded-For` ignored by default and honoured only with
  `TRUST_PROXY`; `/ready` 200 and 503 with per-dependency status (fake probes);
  `/v1/meta` shape with `simulation: true` for the fake adapter; 404 envelope with `requestId`;
  an unexpected 5xx under `NODE_ENV=production` is exactly `{ error: { code: 'INTERNAL', message,
requestId } }` (no `details`, no cause, no stack) while local/sandbox add `details.cause`;
  CORS allows only `APP_BASE_URL`.
- `src/plugins/raw-body.test.ts`: raw bytes preserved only inside the webhook scope; non-JSON
  content accepted; 512 KiB limit enforced.
- `src/readiness.test.ts`: probe timeouts, error sanitisation, under-pressure degradation, and an
  **integration** check against the real PostgreSQL/Redis. `DATABASE_URL`/`REDIS_URL` are resolved
  like the API process does (shell, then the repo-root `.env`, then the `.env.example` defaults).
  The integration cases **skip loudly** on a developer machine without the compose services and
  **fail when `CI=true`**, where the services are always provided.

## Layout

```
src/
  index.ts              process entrypoint, dotenv, graceful shutdown
  server.ts             buildServer(): env validation, plugins, error handler, routes
  errors.ts             error envelope + Fastify error/not-found handlers
  readiness.ts          probes (fake-able) + createInfraProbes (@veilcommerce/db createDb + ioredis)
  version.ts            service name/version from package.json
  plugins/raw-body.ts   Buffer content-type parser for webhook scopes (request.rawBody)
  routes/health.ts      GET /health, GET /ready
  routes/v1/index.ts    /v1 plugin: meta + webhooks scope
  routes/v1/meta.ts     GET /v1/meta
  routes/v1/webhooks.ts /v1/webhooks scope, WEBHOOK_RATE_LIMIT policy, M3 handler checklist
  test-env.ts           test helpers (never reached from the bundle entry)
routes.md               M0 live routes + M1-M5 contract from plan section 5
```

## Follow-ups (not M0)

- `createInfraProbes` owns a one-connection `createDb()` handle for `/ready`. When M1 introduces
  the application-wide `DbHandle` decorator, pass that handle in instead of opening a second pool.
- M1: Supabase JWT verification decorator + tenant-scope guard; M3: webhook handlers and the
  `Idempotency-Key` plugin; M6: OpenAPI document via `@fastify/swagger` (already a dependency).
