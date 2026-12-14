# ADR-0006: Application stack and deployment topology

- Status: Accepted (proposed in plan, pending explicit confirmation). Deployment topology of
  `apps/api` superseded by ADR-0010; identity provider superseded by ADR-0011; stack choices
  otherwise unchanged
- Date: 2026-12-10

> Superseded in part (2026-12-12): the HTTP API runs as a Vercel function inside `apps/web`
> ([ADR-0010](./0010-api-as-vercel-functions-in-web.md)) and accounts are built-in email + password
> records with server-side sessions ([ADR-0011](./0011-built-in-accounts-and-sessions.md)). The body
> below is kept as written on 2026-12-10; ADR-0010 lists which lines it replaces.

- Deciders: project owner (human); drafted by the M0 docs agent from BUILD_MVP_PLAN.md and the
  M0 scaffold report
- Related: plan §2 (Architecture and stack), §3 (Repository layout), §7 (issuer isolation), §14

## Context

Plan §2 names the stack and §14 lists "Fastify/Drizzle/pnpm stack" as proposed without
confirmation. Plan §2 also fixes the hosting shape: "Vercel for web, separate persistent Docker
service for API/worker and Midnight services where required. No long-running proof jobs in a
serverless request handler." The M0 scaffold has implemented the monorepo on these choices.

## Decision

### Languages, frameworks, libraries (all exact-pinned; see root README for versions)

| Concern        | Choice                                                                                                      |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| Web            | Next.js (App Router) + React + TypeScript, Tailwind CSS v4, shadcn-style primitives in `packages/ui`        |
| API            | Fastify 5 with zod schemas (`fastify-type-provider-zod`), helmet, CORS, rate limit, under-pressure          |
| Database       | PostgreSQL 17 with Drizzle ORM + drizzle-kit migrations (`packages/db`)                                     |
| Auth           | Supabase Auth (identity only; authorisation is enforced server-side in our API)                             |
| Jobs           | Redis + BullMQ (`apps/worker`), fed by a transactional outbox table                                         |
| Object storage | Cloudflare R2 private bucket, short-lived signed URLs (M2/M4)                                               |
| Midnight       | Compact contracts, Midnight.js, DApp Connector, Lace (pins: ADR-0008)                                       |
| Monorepo       | pnpm workspaces + Turborepo; TypeScript strict, ESM everywhere                                              |
| Tests          | Vitest (unit/integration), Playwright (e2e), Compact runtime simulation for contracts                       |
| Local infra    | Docker Compose (`infra/docker-compose.yml`: PostgreSQL + Redis; Midnight devnet in a separate compose file) |
| CI             | GitHub Actions (`.github/workflows/ci.yml`)                                                                 |

### Package consumption

Workspace libraries are consumed as TypeScript source ("just-in-time"): each `@veilcommerce/*`
package exports `./src/index.ts`; Next.js uses `transpilePackages`, node apps run under `tsx`, and
Vitest compiles natively. `build` emits `dist/` for caching but nothing consumes it yet. The M6
Dockerfile must choose between `tsx` at runtime and a bundler.

### Deployment topology

- `apps/web` deploys to Vercel (serverless/edge). It performs no payment verification, no
  proving and no issuer signing; it calls the API.
- `apps/api`, `apps/worker` and `apps/privacy-issuer` run as persistent Docker services (one
  host or small cluster). Webhook ingress, reconciliation, outbox processing and Midnight
  transactions live here because they need durable connections, retries and minutes-long jobs.
- `apps/privacy-issuer` is network-isolated from the public internet; only the worker talks to it.
- Midnight node/indexer/proof server run as Docker services for local development and as a
  persistent service (or a managed public test network) for deployed environments. **No proof
  generation or chain submission ever runs inside a serverless request handler.**

### Environment and configuration

All configuration is validated at startup by `packages/config` (zod). `APP_ENV` separates
`local | sandbox | production`; the production-money guard refuses mainnet and live providers
unless `APP_ENV=production` and `ALLOW_PRODUCTION_PAYMENTS=true`.

## Consequences

Positive:

- Single language (TypeScript) across web, API, worker, issuer and contract tests.
- Fastify + zod gives runtime input schemas and standard error envelopes (plan §5) cheaply.
- Drizzle keeps SQL explicit, which matters for tenant-scoped queries and RLS tests (plan §4).
- Vercel for the web app avoids running a Node web server, while the persistent Docker tier
  keeps long jobs off serverless.

Negative:

- Two deployment targets (Vercel + Docker) mean two runbooks and two secret stores.
- Supabase Auth adds an external dependency; local development needs either the Supabase CLI
  stack or a documented stub (M1 decision).
- Midnight.js 6 ships WASM with top-level await; bundling it inside Next.js is unverified risk
  (spike §8). The wallet/claim UI may need to be an isolated client-only module or a separate
  Vite app (decide in M5).

## Alternatives considered

| Alternative                       | Why not                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------ |
| Next.js API routes for everything | Serverless handlers cannot host long-running proof/reconciliation jobs         |
| NestJS / Express                  | Fastify is lighter, has first-class schema validation and Fastify 5 is current |
| Prisma                            | Heavier runtime, less control over SQL for RLS and tenant scoping              |
| Own auth                          | Not core; Supabase Auth gives email/magic-link quickly                         |
| Nx / Lerna / Yarn                 | pnpm + Turbo is the plan's choice and the scaffold's reality                   |
| Full Kubernetes                   | Over-provisioned for a solo-developer pilot                                    |

## Required confirmations

- [ ] Project owner confirms the Fastify/Drizzle/pnpm stack and the Vercel + Docker topology
      (plan §14 lists the stack as unconfirmed).
- [ ] Project owner confirms no paid infrastructure (Vercel plans, hosts, managed DB) is created
      before explicit authorisation (plan §13).

## Follow-ups

- M1: Supabase Auth integration and local auth strategy.
- M5: Midnight client bundling decision (Next.js dynamic import vs separate Vite app).
- M6: Dockerfiles (tsx vs bundler), deployment runbook, backups, observability.
