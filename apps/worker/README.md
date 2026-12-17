# @veilcommerce/worker

Background worker for VeilCommerce (plan §2: `PostgreSQL -> transactional outbox -> worker`).
It moves due outbox rows onto BullMQ queues and runs the processors that deliver orders, talk
to the privacy issuer and reconcile payments.

**Milestone status: M4 and M5 done.** The outbox poller, queue layout, dedupe mapping, backoff and
graceful shutdown are real and unit-tested, as are the `delivery` queue's processors
(`send_order_email`, `deliver_order`) wired to `@veilcommerce/email` and the real download-token
repository. The outbox store wired at startup is `@veilcommerce/db`'s Postgres-backed
`OutboxRepository` (`SELECT ... FOR UPDATE SKIP LOCKED`); `InMemoryOutboxStore` remains only as the
test/simulation adapter. The `credential-issuance` queue's processors (`issue_credential`,
`revoke_credential`, `src/jobs/credential-issuance.ts`) call `apps/privacy-issuer` over the
internal network (`src/issuer-client.ts`) and reconcile by commitment before ever resubmitting
(docs/M5_DESIGN.md §4). The `reconciliation` queue's own job types stay open (`reconciliation`'s
payment sweep for the OWNER-BLOCKED providers is tracked separately, `docs/M3_REPORT.md` §7 item 4).

## Running

```sh
cp .env.example .env            # repo root; REDIS_URL defaults to redis://localhost:6379
docker compose -f infra/docker-compose.yml up -d redis
pnpm --filter @veilcommerce/worker dev
```

Env is validated at boot by `@veilcommerce/config` (`loadServerEnv`); a missing or mainnet
configuration refuses to start. Logs are pino with redaction of connection strings, secrets and
buyer PII (`src/logger.ts`).

## Queues

| Queue                 | Job types                                   | Purpose                                                       |
| --------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| `delivery`            | `send_order_email`, `deliver_order`         | Receipts, magic links, download authorisation (plan §6.6)     |
| `credential-issuance` | `issue_credential`, `revoke_credential`     | Hand-off to `apps/privacy-issuer` for Midnight (plan §7)      |
| `reconciliation`      | `reconcile_payment`, `reconcile_credential` | Missed webhooks, stuck attempts, uncertain submissions (§6.8) |

Names live in `src/queues.ts`; payload schemas (zod) in `src/jobs/*.ts`. Payloads carry **ids
only** (store, order, entitlement, credential). E-mail addresses, tokens, signed URLs and any
Midnight secret material are loaded by the processor at run time and never written to Redis.
Every payload carries `storeId`; the poller parks rows whose payload scope disagrees with the
row scope (tenant isolation, plan §9).

## Outbox poller and dedupe semantics

`OutboxPoller` (`src/outbox/poller.ts`) depends on two ports:

- `OutboxStore` (`src/outbox/port.ts`) with `fetchDueJobs({ now, limit })` and
  `markAttempt({ id, now, outcome })`. M4 provides the Drizzle implementation in
  `@veilcommerce/db` (`SELECT ... FOR UPDATE SKIP LOCKED`, `UNIQUE(dedupe_key)`).
  `InMemoryOutboxStore` is the test/simulation adapter.
- `QueuePort` (`src/queues.ts`). `BullmqQueue` wraps a real BullMQ `Queue`; `InMemoryQueue` is
  the unit-test fake with the same custom-jobId semantics.

Dedupe (plan §6.5: "duplicate webhooks must not create extra entitlements, emails or charges"):

1. **Database layer (M4):** the webhook handler inserts an outbox row inside the settlement
   transaction with a dedupe key such as `payment-settled/<paymentAttemptId>/<providerEventId>`
   (`composeDedupeKey`). `UNIQUE(dedupe_key)` rejects a second row for the same event.
2. **Queue layer (here):** `buildJobId(type, dedupeKey)` = `<type>__<sha256(type NUL key)[0:32]>`
   is the BullMQ `jobId`. BullMQ treats custom ids as unique for as long as the job exists
   (waiting, delayed, active, or completed/failed inside the retention window: 24 h completed,
   7 d failed). Re-polling a row, or two rows sharing a key, therefore yields **one** job; the
   poller records the second as `enqueued` with `duplicate: true`. Hashing keeps ids fixed-width
   and avoids BullMQ's ban on `:` and all-digit ids. The raw key stays in the job data.
3. **Processor layer (M4):** processors must still be idempotent per `dedupeKey` (provider
   idempotency keys for e-mail/payment calls, commitment lookups before issuing) because external
   delivery is at-least-once and the retention window is finite.

Each tick:

- fetches up to `batchSize` due rows (oldest first);
- validates the payload against the job registry; invalid payload, type/queue mismatch or tenant
  mismatch **parks** the row immediately (`kind: 'parked'`, reason recorded) for an operator;
- enqueues with `jobId`, `attempts` and `backoff` derived from the backoff policy;
- on enqueue failure (Redis down) schedules a retry at `now + computeBackoffMs(attempts)`;
  after `maxAttempts` the row is parked.

Backoff (`src/backoff.ts`): `min(maxMs, baseMs * factor^(n-1))`, default 5 s base, factor 2,
cap 10 min, 8 attempts -> 5 s, 10 s, 20 s, 40 s, 80 s, 160 s, 320 s, then parked. The same
`attempts`/`backoff` are passed to BullMQ so processor failures in M4 retry on the same curve
(BullMQ's built-in exponential strategy is uncapped; the attempt limit bounds it).

Shutdown: `SIGTERM`/`SIGINT` call `poller.stop()` (waits for the in-flight tick so no row is
half-marked), close the BullMQ workers (finishing active jobs), close queues, quit Redis. A 15 s
grace timer forces exit if a processor hangs.

## Tests

```sh
pnpm --filter @veilcommerce/worker test
```

Unit tests cover: each due job enqueued once with a deterministic id; duplicates within and
across ticks create no extra work; the backoff schedule and cap; parking of poisoned rows;
`start()`/`stop()` drains the in-flight tick and never polls afterwards.

`src/outbox/redis.integration.test.ts` runs against a real Redis and asserts one BullMQ job for a
duplicated dedupe key. `REDIS_URL` is resolved like the worker process does: shell environment,
then the repo-root `.env`, then the compose default `redis://localhost:6379` (so the documented port
knobs in `.env` are honoured and the test never silently hits another project's Redis). When Redis
is not reachable it **skips loudly** on a developer machine and **fails when `CI=true`** (CI
provides Redis, so a skip there would hide a broken test).

## What M4 and M5 delivered, and what is still open

Delivered (see `docs/M4_REPORT.md`, `docs/M5_REPORT.md`):

- `@veilcommerce/db` `OutboxRepository` implementing `OutboxStore` with row locking.
- The `delivery` queue's processors: order e-mail + magic link, both idempotent per `dedupeKey`.
- `src/jobs/delivery.integration.test.ts` against a real Postgres (4 tests).
- The `credential-issuance` queue's processors: `processIssueCredential` and
  `processRevokeCredential`, each reconciling by commitment with `apps/privacy-issuer` before ever
  resubmitting, so a crash between "issuer confirmed" and "DB write recorded" repairs itself on
  retry instead of double-submitting.
- `src/jobs/credential-issuance.integration.test.ts` against a real Postgres AND a real
  `apps/privacy-issuer` instance (its `MidnightSimulationSigner`, running the real compiled
  purchase-entitlement contract) - 6 tests.

Still open:

- The `reconciliation` queue's own job types (`reconcile_payment`/`reconcile_credential`) — M3's
  payment reconciliation runs as an independent periodic sweep
  (`apps/worker/src/reconcile/payment-sweep.ts`), not routed through this outbox/queue pipeline yet.
- Dead-letter review tooling and queue-age metrics (plan §9 monitoring).
