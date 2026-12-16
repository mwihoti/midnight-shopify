# M4 report: delivery & operations

Date: 2026-12-17. Plan reference: `docs/BUILD_MVP_PLAN.md` §8 (M4 scope and gate), §13 (a report is
required before M5). The implementation contract is `docs/M4_DESIGN.md`; it extends
`docs/M3_DESIGN.md` (checkout, payments, reconciliation) — no new ADR was needed for M4.

**M4 acceptance gate (plan §8): a settled order delivers once logically; failure/retry and
expired/unauthorized links are tested.** §3 is the evidence.

Legend: **VERIFIED** = run on the development machine with the stated result. **OWNER-BLOCKED** =
real engineering that cannot be exercised live in this environment, carried forward from M3,
unchanged by M4. Counts are copied from the tool output of the run named in each row.

## 1. What M4 delivered

| Area                  | State at M4                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entitlements          | One `entitlements` row per purchased unit, minted by `fulfillmentRepository.fulfillOrder(scope, storeId, orderId)` — the single function every "an order just became paid" call site (webhook ingress, the M3 reconciliation sweep, the new merchant exception route) invokes immediately after the order transitions to `paid`. Idempotent by construction: `entitlementsRepository.createForOrder` and `outboxRepository.enqueue` both `onConflictDoNothing` on a unique index, so calling `fulfillOrder` redundantly from more than one call site mints nothing extra — the gate's "delivers once logically" is a database constraint, not caller discipline.                         |
| Outbox worker         | The real Postgres-backed `outboxRepository` (`fetchDue`/`markRetry`/`markParked`/`markSucceeded`/`markFailed`, all drizzle typed-builder queries, no raw `sql` crossing a table) replaces the M0 in-memory simulation in `apps/worker/src/index.ts`. The `OutboxPoller`/`OutboxStore` port only ever moves a row `pending -> processing` (handed to BullMQ) or retries/parks it; the job PROCESSOR and the `Worker`'s own `'failed'` handler (gated on BullMQ's `attemptsMade >= attempts`) own the terminal `succeeded`/`failed` transition directly, not through the port.                                                                                                             |
| Delivery processors   | `processSendOrderEmail` (receipt) and `processDeliverOrder` (mints one fresh download token per active entitlement, resolves the real sold filename at its frozen `asset_version` — never "latest" — sends one magic-link email if any links exist, then transitions the order to `fulfilled`, a safe no-op on retry) in `apps/worker/src/jobs/delivery.ts`.                                                                                                                                                                                                                                                                                                                             |
| Download tokens       | A random 32-byte bearer secret; only its SHA-256 hash is ever persisted (`download_tokens.token_hash`, globally unique). No "find an existing usable token" operation exists anywhere — the raw value is unrecoverable once minted, so every caller that needs a working link mints a fresh one every time (harmless: an extra un-delivered token is bounded by `max_uses`/`expires_at`, not a vulnerability). Single-use enforcement is the `UPDATE ... WHERE use_count < max_uses` itself, the actual concurrency guard, not a prior read.                                                                                                                                             |
| Signed downloads      | `GET /v1/public/downloads/:token` — no new `StoragePort` method; the route streams bytes through the existing `read()` after validating the token + entitlement + asset state and incrementing `use_count` in one short transaction, with the (potentially large) object read done OUTSIDE that transaction. Every failure mode — unknown, expired, exhausted, a revoked entitlement, an unverified asset — answers the byte-identical `404`.                                                                                                                                                                                                                                            |
| `@veilcommerce/email` | New package mirroring `@veilcommerce/payments`'s shape: `EmailAdapter` interface, `createFakeEmailAdapter` (SIMULATION, same construction guard as `fake` payments), `createHttpEmailAdapter` (real Resend-shaped adapter, implemented, never live-exercised — OWNER-BLOCKED, no `EMAIL_API_KEY`), pure `receiptEmail`/`magicLinkEmail` templates. New `EMAIL_PROVIDER` env var (`fake`\|`http`, default `fake`, worker-only).                                                                                                                                                                                                                                                           |
| Exception resolution  | `POST /v1/stores/:id/orders/:orderId/exception` (manager-only): `confirm_paid` is an explicit OPERATOR OVERRIDE of automatic settlement — `decideSettlement` (M3) already cannot reach `settled` on a mismatched amount, so a human taking this action is asserting they personally checked the provider's own dashboard/explorer; `settledAmount` is required, never defaulted, and audit-logged twice (the ordinary `payment_attempt.settled` row, plus an explicit one carrying `operatorOverride: true`). `cancel` fails the attempt and cancels the order. Both require the order to already be `payment_exception`, checked by the route itself. New `docs/THREAT_MODEL.md` §3.12. |
| Refunds               | `POST /v1/stores/:id/orders/:orderId/refund` (manager-only): `request`/`confirm`/`reject`, guarded by `canTransitionRefund` (`@veilcommerce/shared`, written in M0, unused until now). `confirm` also revokes every entitlement for the order — no separate action is needed on `download_tokens`, since the download route re-checks the owning entitlement's state on every redemption. Per the plan's non-custodial design, this route only RECORDS a refund the merchant executed off-platform; it moves no money itself.                                                                                                                                                            |
| API routes            | `GET /v1/public/downloads/:token`, `POST /v1/stores/:id/orders/:orderId/exception`, `POST /v1/stores/:id/orders/:orderId/refund`. The existing `CheckoutResultDto`/`MerchantOrderDto` shapes grew `downloads: DownloadLinkDto[]` and `refundStatus: string` respectively. Fully documented in `apps/api/routes.md`'s new M4 section.                                                                                                                                                                                                                                                                                                                                                     |
| Web (`apps/web`)      | `/downloads/[token]` (a landing/confirmation page that never calls the single-use redemption route itself — only the buyer's explicit button press does, so a page reload can never silently burn part of a token's bounded use budget); the buyer order-status page's downloads section; a new merchant order-detail page (`/dashboard/[storeId]/orders/[orderId]`, did not exist before M4) with the exception-resolution form and the refund actions.                                                                                                                                                                                                                                 |
| Security              | `docs/THREAT_MODEL.md`: fixed a stale diagram line that pre-committed to a signed-GET-URL design M4 did not actually build; added boundary 12 (the `confirm_paid` human operator-override); updated the T4 (exception resolution), T5 (asset URL leakage — now streamed, entitlement-gated, never a signed URL) and T12 (download-token guessing) threat rows.                                                                                                                                                                                                                                                                                                                           |

Not in M4, deliberately (`docs/M4_DESIGN.md` §1): `privacy_credentials`, the `credential-issuance`
queue's processors (`issue_credential`/`revoke_credential` stay the M0 "not implemented" stub —
only entitlement revocation, a row flip, happens in M4); the `reconciliation` queue's own job types
(`reconcile_payment`/`reconcile_credential` stay unimplemented — M3's periodic sweep already covers
every automatic reconciliation path this milestone needs, and no caller yet triggers a one-off
per-item job). No new database migration was needed at all — `entitlements`, `download_tokens`,
`outbox_jobs` and `orders.refund_status` were already created with full RLS in M0–M3 as forward
scaffolding; M4 is the first milestone to read and write them.

## 2. Design deviations

Every departure from the earliest drafts of `docs/M4_DESIGN.md` was caught and corrected **before**
the corresponding code was written against the wrong assumption, and the document's text was
updated in place rather than left to drift:

- An early design assumed download tokens could be "found and reused if still usable." Impossible
  given the schema's own design (only the hash is ever persisted) — corrected to "always mint a
  fresh token on every call that needs a working link," before any repository code existed.
- An early design assumed `downloadTokensRepository.getUsableByToken` would need a `storeId`
  parameter and the route a `:slug` path segment. Unnecessary — `token_hash` is globally unique —
  and dropped before the route or the worker's URL-building code was written, which also removed an
  entire planned "resolve a store's slug from its id in the worker" sub-problem.
- An early draft of `processDeliverOrder` used a placeholder filename (`'your file'`) for every
  download link. Replaced with `entitlementsRepository.resolveSoldAsset`, which resolves the real
  filename at the order item's frozen `asset_version` (two separate typed queries joined in JS, not
  a raw-`sql` correlated subquery across `order_items`/`product_assets` — the exact bug class M3
  found three times, see `docs/M3_DESIGN.md` §10).
- A stray `QUEUE_NAMES` import/re-export in the first draft of `fulfillmentRepository` (confused
  with the worker's own `queueForJobType`; `outbox_jobs` has no `queue` column) was removed before
  it was ever typechecked.

Two deviations were caught by tooling after the code was written, both fixed immediately:

- `apps/worker`'s `DeliveryJobDeps.db` and `createDbOutboxStore`'s parameter were first typed as the
  raw drizzle `Db`, not the `DbHandle` every scope helper (`withServiceScope`, etc.) actually
  requires — a typecheck error, fixed by correcting the type imports.
- `apps/api/src/routes/v1/downloads.ts`'s `Readable.fromWeb(stream)` call failed to typecheck only
  from `apps/web` (not from `apps/api` itself): `StoragePort.read()`'s declared return type names
  the ambient global `ReadableStream`, which resolves to a structurally different type depending on
  which `lib` a _consuming_ package's tsconfig enables (Next.js adds `dom`/`dom.iterable`; `apps/api`
  does not), and `Readable.fromWeb` specifically wants `node:stream/web`'s own type. Fixed by casting
  through `unknown` to that exact type at the one call site, independent of whichever lib happened
  to be in scope for the project doing the typechecking.

One scope decision, not a bug: `apps/worker` does not crash at boot when `SECRET_ENCRYPTION_KEY` is
unset (mirroring `apps/api`'s own "lazy failure, only the dependent route fails" convention) — a
dead-code standalone `apps/worker/src/secrets.ts` was written against the opposite assumption, found
unused, and deleted before it ever had a caller.

## 3. Acceptance gate evidence

The gate is asserted at two levels, both against a real Postgres (and, for the worker suite, a real
email adapter double and real stored bytes).

- **`apps/api/src/fulfillment.integration.test.ts`** (14 tests) — a settled webhook creates exactly
  one `active` entitlement per purchased unit and exactly two outbox rows (`send_order_email`,
  `deliver_order`); calling `fulfillmentRepository.fulfillOrder` a SECOND time for the same order
  (simulating a webhook retry racing a reconciliation sweep reaching the same order) mints NO
  additional entitlements and NO additional outbox rows — **the gate's "delivers once logically"
  proved directly, at the repository layer that actually enforces it**; the exception route's
  `confirm_paid` (fulfils the order), `cancel` (no entitlements/outbox rows), the 409 outside
  `payment_exception`, and a 403 for a non-manager member; the refund route's `request -> confirm`
  (revokes every entitlement and empties the buyer's `downloads` projection even on an otherwise-
  fulfilled order), `reject`, and a 409 on `confirm` from `none`; and the download route's real
  byte-for-byte round trip, an unknown token, a single-use token that works once then answers `404`,
  an already-expired token, and a token whose owning entitlement was later revoked by a refund —
  every failure mode answering the exact same body.
- **`apps/worker/src/jobs/delivery.integration.test.ts`** (4 tests) — `processSendOrderEmail` sends
  exactly one receipt to the buyer's real (encrypted-then-decrypted) address; `processDeliverOrder`
  mints one token per active entitlement, sends one magic-link email, and transitions the order to
  `fulfilled`; **retrying `processDeliverOrder` against an already-`fulfilled` order is a safe no-op
  on order state but still mints a fresh, different token each time** — the "failure/retry" half of
  the gate, proved directly; a revoked entitlement is skipped entirely (no link, and no e-mail at
  all if it was the only one), while the order still fulfils.

Both suites also run as part of the ordinary `apps/api`/`apps/worker` `pnpm test` runs reported in
§4; they are called out here because together they are the gate's evidence, the same role
`checkout.integration.test.ts` and `payment-sweep.integration.test.ts` played for M3.

## 4. Verification

Infrastructure: `docker compose -f infra/docker-compose.yml` postgres/redis healthy on 127.0.0.1.
**No test suite was pointed at the Neon database.**

| Command                                        | Result                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm turbo run typecheck lint build --force`  | VERIFIED: 41/41 tasks                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pnpm turbo run test --concurrency=1 --force`  | VERIFIED: 26/26 tasks, **1,324 tests passed, 8 skipped** (the skips are the MinIO suite, same as M2/M3): shared 146, config 67, contracts-purchase-entitlement 24, email 9 (new package), ui 49, commerce 21, storage 153, payments 21, db 56, midnight 13, payments-hushh 214, privacy-issuer 19, api 191 (+14 new), web 311 (+12 new), worker 30 (+4 new)                                                            |
| `pnpm format:check`                            | VERIFIED: "All matched files use Prettier code style!" (after one `prettier --write` pass over files touched across this milestone's several contributors)                                                                                                                                                                                                                                                             |
| `pnpm e2e` (Playwright, `apps/web` dev server) | VERIFIED: **17/17 passed**. (One transient run showed two failures caused by a leftover `apps/worker` process from manual UI verification still polling the shared dev database mid-suite — killing it and re-running produced a clean 17/17; a third, unrelated flake under 4-worker parallelism on `m2-catalogue.spec.ts` reproduced as a pass in isolation and on the next full run. Neither was an M4 regression.) |
| Secrets grep over every changed/untracked file | VERIFIED: no match for a private key marker, a Neon connection string, or an `sk-`/`AKIA`-shaped token outside test fixtures' own well-known AWS example key and `.env`/`.env.example`'s placeholders                                                                                                                                                                                                                  |

## 5. Problems found and fixed during M4

### 5.1 A leftover background worker process interfered with the e2e suite (environment, not code)

While verifying the new `apps/web` UI end-to-end, a `pnpm --filter @veilcommerce/worker dev` process
was started against the shared local development Postgres/Redis and left running. The next full
`pnpm e2e` run showed two failures that looked like real regressions:

| Symptom                                                                                                | Actual cause                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `m2-tenancy.spec.ts`: `/api/v1/stores/:id/products` answered `500` instead of `404`                    | A race between the leftover worker's own DB activity and the test's tenant-isolation assertions against the same shared database.                                                                                                                                                                                                                                                                                                      |
| `m3-checkout.spec.ts`: the buyer order-status pill read `"Fulfilled"` where the spec asserted `"Paid"` | **Not a bug.** The leftover worker genuinely processed the order's `deliver_order` outbox job (real M4 behaviour) before the test's own assertion ran — the order really did finish fulfilling. The M3-era spec's assumption ("no delivery happens, so it stays `Paid`") is simply now a stale precondition in an environment where a worker happens to be running against the same database, which CI's per-run topology does not do. |

Resolution: killed the stray process; the next full `pnpm e2e` run was a clean 17/17, including
both specs above. No production code change was needed. Recorded here because it is exactly the
kind of cross-process interference a report should surface rather than quietly re-run away — a
real worker process racing e2e tests against a shared database is a legitimate thing to guard
against if this project ever runs its e2e suite with a worker deliberately alongside it (not yet
the case: `playwright.config.ts`'s `webServer` starts only `apps/web`).

### 5.2 A cross-package global-type mismatch, caught by tooling before any user ever saw it

See §2's second tooling-caught deviation (`Readable.fromWeb` / `ReadableStream`). Listed again here
because it is the kind of class-of-bug this project's reports track deliberately: `apps/api`
typechecked clean on its own, and the bug was invisible until `apps/web`'s own `pnpm typecheck` was
run — a reminder that a package boundary's declared types can still depend on which `tsconfig` a
_consumer_ uses, not just the package's own. Fixed with a narrow, explicit cast at the one call
site that needs it, not by changing `StoragePort`'s public type (which would have been a much wider
change for a problem that is purely about `Readable.fromWeb`'s specific expectations).

No real production correctness bug (as opposed to a tooling/typecheck/environment issue) was found
in the M4 delivery, entitlement, download-token, outbox, exception or refund code during this
milestone's review, integration-test-writing, or manual e2e verification passes.

## 6. Deployment state

Unchanged from M3 in topology, and **not yet exercised against the live deployment**: every
`*.vercel.app` host still times out at TCP connect from this network (the M1–M3 open item, still
open). M4's gate evidence in §3 rests entirely on local suites. Migrations 0007/0008 remain unapplied
to Neon (carried forward from M3; M4 itself needed no new migration at all, see §1).

| Step                                              | State                                                                                          |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Migrations 0007/0008 applied to Neon              | **NOT DONE** — owner step, needs the direct endpoint (RUNBOOK §10.2)                           |
| M4 gate on the live deployment                    | **NOT DONE** — see §7                                                                          |
| Real email provider credentials (`EMAIL_API_KEY`) | **NOT DONE** — owner step; `@veilcommerce/email`'s HTTP adapter stays OWNER-BLOCKED until then |

## 7. Open items for M5

Carried forward from M3, still open (unchanged by M4, not in M4's scope):

1. Every `*.vercel.app` host times out at TCP connect from this network — still open, now a fourth
   milestone old.
2. Rotate the Neon owner password (pasted into a chat on 2026-12-12; RUNBOOK §10.2) — still
   outstanding.
3. Provide real sandbox credentials/wallets/RPC access for `request-network`, `onchain-watcher` and
   `hushh` (payments) and `EMAIL_API_KEY` (email) so these adapters can finally be live-exercised.
4. Wire worker-side reconciliation polling for the three OWNER-BLOCKED payment providers once they
   are live-exercisable.
5. Keep `.env` and `.env.example` in sync going forward — still no CI check for key drift between
   them (M3 §7 item 7, not picked up in M4).

New from M4:

6. **M5 scope proper**: `privacy_credentials`, the `credential-issuance` queue's processors
   (`issue_credential`/`revoke_credential`), and the Midnight-side claim flow this milestone
   deliberately left as the M0 stub.
7. No per-route rate limit on `GET /v1/public/downloads/:token` yet (`docs/THREAT_MODEL.md` T12) —
   left to M6 alongside the other residual rate-limiting items (T19).
8. `apps/worker/src/reconcile/payment-sweep.ts` does not yet trigger `fulfillmentRepository
.fulfillOrder` for an order the sweep discovers as `paid` by any path other than the one it
   already covers (it does call it, but only ever through the same `decideSettlement`-driven
   transition webhook ingress uses) — confirm this remains the only automatic path into
   `fulfillOrder` before M5 adds a fourth (credential issuance may want its own trigger).
9. Consider the §5.1 class of cross-process interference (a worker left running against a shared
   dev database, racing an e2e run on the same database) when this project's e2e topology ever
   grows to include the worker deliberately — a `pnpm e2e`-adjacent guard (checking for such a
   process, or isolating the e2e database) would catch it earlier than a confusing spec failure.
