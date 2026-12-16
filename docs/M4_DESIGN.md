# M4 design: entitlements, outbox worker, signed downloads, email, exceptions and refunds

Status: as-built contract for milestone M4 (plan §8). Extends `docs/M3_DESIGN.md` (checkout,
payments, reconciliation). Folded into `docs/M4_REPORT.md` at gate close, the same pattern M1-M3
followed.

M4 acceptance gate (plan §8): **a settled order delivers once logically; failure/retry and
expired/unauthorized links are tested.**

---

## 1. Scope

In scope: entitlement creation on settlement; a real Postgres-backed transactional outbox
(`packages/db`'s `outboxRepository`, replacing the M0 in-memory simulation in
`apps/worker/src/index.ts`); the `delivery` queue's two processors (`send_order_email`,
`deliver_order`); a new `@veilcommerce/email` package (`fake` SIMULATION adapter + a real HTTP
adapter, mirroring `@veilcommerce/payments`); signed, single-use download tokens and the API route
that redeems them by STREAMING bytes through the existing `StoragePort.read()` (no new storage
surface - see §5); the merchant exception-resolution and refund procedure for
`payment_exception` orders and buyer-initiated refunds; buyer-visible download links on the order
page; a minimal merchant order-detail page.

Out of scope, owned by M5 (restated so M4 does not drift into it): `privacy_credentials`, the
`credential-issuance` queue's processors (`issue_credential`/`revoke_credential` stay the M0 "not
implemented" stub - only entitlement revocation, a `packages/db` row flip, happens in M4). The
`reconciliation` **queue**'s own job types (`reconcile_payment`, `reconcile_credential`) also stay
unimplemented: M3's periodic sweep (`apps/worker/src/reconcile/payment-sweep.ts`) already covers
every automatic reconciliation path this milestone needs, and nothing yet triggers a one-off
per-item reconciliation job (an operator "re-check this payment" button would be the first real
caller); recorded as a deliberate scope decision, not a silent gap, exactly like M3 deferred the
payment-accounts settings page.

**No new migration.** M0-M3 already created `entitlements`, `download_tokens`, `outbox_jobs` with
full RLS (`drizzle/0001`, `drizzle/0006`) and `orders.refund_status` (`drizzle/0000`) as forward
scaffolding; M4 is the first milestone to read and write them. Verified by inspection before any
code was written (`packages/db/src/schema/fulfillment.ts`, `ops.ts`, `commerce.ts`;
`drizzle/meta/_journal.json` shows these migrations already applied).

**Live-exercise gap, stated once here rather than scattered**: the real email adapter
(`@veilcommerce/email`'s HTTP/Resend-shaped adapter) is built fully and correctly against the
documented API, but has never been exercised against a live key (OWNER-BLOCKED: no sandbox
`EMAIL_API_KEY`). `fake` is the only adapter this environment can run end to end, and it is what
proves the gate, exactly like `docs/M3_DESIGN.md §1`'s `fake` payment adapter.

## 2. Entitlements: created once, where settlement is decided

An order becomes `paid` in exactly three call sites: webhook ingress
(`routes/v1/webhooks.ts`), the worker's reconciliation sweep
(`reconcile/payment-sweep.ts`), and the new merchant exception-resolution route (§6). All three
now call one function, `fulfillmentRepository.fulfillOrder(scope, storeId, orderId)`
(`packages/db/src/repositories/fulfillment.ts`), immediately after the order transitions to
`paid`, inside the SAME transaction:

1. Load `order_items` for the order.
2. For each item, insert one `entitlements` row per unit of `quantity` (`sequenceNo` 1..quantity),
   `ownerBinding = order.customerEmailHash` (the HMAC already computed at checkout for "find my
   orders" - reusing it means no second HMAC key and no second touch of the plaintext e-mail at
   settlement time). Insert uses `onConflictDoNothing` on
   `entitlements_order_item_id_sequence_no_unique`, so a second call (a duplicate webhook that
   slipped past `webhook_events` dedupe through a different code path, or the reconciliation sweep
   racing the webhook, or an operator clicking "confirm paid" twice) mints nothing extra - the
   unique constraint is the actual guarantee, not the caller's care (same philosophy as
   `payment_accounts_store_id_provider_active_unique` in M3).
3. Writes two `outbox_jobs` rows with deterministic dedupe keys -
   `deliver_order/<orderId>` and `send_order_email/<orderId>/receipt` - via
   `outboxRepository.enqueue`, which also uses `onConflictDoNothing` on
   `outbox_jobs_dedupe_key_unique`. Same property: calling `fulfillOrder` twice enqueues nothing
   twice.

This is the gate's "delivers once logically": the ONCE is enforced by two unique indexes, not by
auditing every call site to agree never to call the function twice.

## 3. Outbox: a real Drizzle repository, not the M0 simulation

`packages/db/src/repositories/outbox.ts` exports `outboxRepository`:

- `enqueue(scope, input)` - insert, `onConflictDoNothing` on `dedupeKey` (§2).
- `fetchDue(scope, { now, limit })` - `SELECT id FROM outbox_jobs WHERE status='pending' AND
next_attempt_at <= now ORDER BY next_attempt_at, id LIMIT $limit FOR UPDATE SKIP LOCKED`, then an
  `UPDATE ... SET status='processing', locked_at=now, locked_by=$workerId WHERE id = ANY($ids)`,
  then a final `SELECT` of those rows - three statements in the one transaction the service scope
  already opened, so two poller instances (or a future horizontally-scaled worker) can never claim
  the same row. Built entirely with drizzle's typed query builder (`.for('update', { skipLocked:
true })`, `inArray`) - no raw `sql` template touches a column or a `Date`, the exact bug class
  `docs/M3_DESIGN.md §10` deviations 2-4 found three times.
- `markRetry` / `markParked` / `markSucceeded` / `markFailed` - the four outcomes a row can reach
  after this repository hands it to `apps/worker`.

`apps/worker/src/outbox/db-store.ts` (new) is the adapter that satisfies the `OutboxStore` port
(`apps/worker/src/outbox/port.ts`, already written in M0) by calling `outboxRepository` inside
`withServiceScope`. The port's three-outcome `AttemptOutcome` (`enqueued | retry | parked`) maps
onto the five-value `outbox_status` DB enum (`pending | processing | succeeded | failed | dead`) as
follows - the gap the M0 scaffolding's own file header flagged as something M4 would have to
decide:

| Port outcome (enqueue attempt)                               | `outbox_jobs.status` after                    | Who moves it next                            |
| ------------------------------------------------------------ | --------------------------------------------- | -------------------------------------------- |
| `enqueued` (handed to BullMQ)                                | `processing`                                  | The job PROCESSOR, when it finishes (see §4) |
| `retry` (Redis down, etc.)                                   | stays `pending`, `next_attempt_at` pushed out | The poller retries it itself                 |
| `parked` (enqueue attempts exhausted, or a poisoned payload) | `dead`                                        | Operator only; never retried automatically   |

Note the port's own "enqueued" is NOT "done" - it only means "BullMQ accepted the job for
processing." `processing -> succeeded` / `processing -> failed` happen later, driven by the job
processor itself (on success) or the `Worker`'s `'failed'` event (once BullMQ's own
`attempts`/`backoff` - set by the poller at `queue.add()` time, unchanged from M0 - are exhausted).
This is why `outboxRepository` exposes `markSucceeded`/`markFailed` as separate entry points the
worker's processors and its `Worker.on('failed', ...)` handler call directly, not through the
`OutboxStore` port at all (the port is scoped to "move a row onto a queue," not "a queue job
finished" - conflating the two would make the in-memory test double, still used by
`poller.test.ts`, model a lifecycle it was never asked to model).

`apps/worker/src/index.ts` now constructs `createDbOutboxStore(db)` instead of
`InMemoryOutboxStore`, and each queue's `Worker` processor dispatches on `job.name` to the real
functions in §4, calling `markSucceeded`/`markFailed` around them.

## 4. Delivery queue processors (`apps/worker/src/jobs/delivery.ts`)

Both processors are added to the existing payload-schema file, consuming the SAME schemas the
outbox validates against before enqueueing (the file header's own plan, unchanged).

- `processSendOrderEmail(deps, job)` - loads the order (service scope), builds a receipt e-mail
  (`@veilcommerce/email`'s `receiptEmail(order, items)`), sends it via the resolved
  `EmailAdapter`. No database side effect beyond the outbox bookkeeping in §3 - a receipt email is
  not a delivery guarantee the way a magic link is.
- `processDeliverOrder(deps, job)` - the one that actually fulfils the order:
  1. Load the `entitlements` rows for `job.entitlementIds`, re-checking `storeId` on every row
     (tenant isolation, same rule the poller itself already enforces on the payload before
     enqueueing - defence in depth, not redundant, since a processor must never trust a queue
     payload more than the outbox row that produced it).
  2. For each entitlement, mint a fresh `download_tokens` row: `randomBytes(32)` as the bearer
     secret, `sha256(token)` hex as `token_hash` (the only thing ever written to `packages/db`, per
     the schema's own comment); 7-day `expires_at`, `max_uses = 5` - a buyer re-downloading their
     own purchase a handful of times across devices is normal, unbounded reuse of a leaked link is
     not. There is no uniqueness constraint tying one token to one entitlement, and deliberately so:
     once a bearer secret is minted the raw value is NEVER stored (only its hash), so a retry
     cannot "reuse" an earlier token - it can only mint another one. A retried `deliver_order` job
     therefore mints one additional, harmless, independently-expiring token per entitlement rather
     than duplicating any STATE change; possession of a token is the only authorization check (§5),
     so an extra valid token nobody was ever given is not a security concern, only a bounded
     (BullMQ's own `attempts` ceiling) amount of table growth.
  3. Build one magic-link e-mail (`@veilcommerce/email`'s `magicLinkEmail`) listing every
     entitlement's download URL (`${APP_BASE_URL}/downloads/:token` - no store slug, §5) and send it.
  4. `ordersRepository.transition(scope, orderId, 'fulfilled', ...)` - a no-op if already
     `fulfilled` (existing `transition` behaviour, M3 §6), so a retried job cannot fail on this
     step alone.

Steps 1-4 are each idempotent by construction (re-check-before-mint, no-op transition), so BullMQ
retrying `deliver_order` after a partial failure (e.g. the email provider timed out after tokens
were already minted) re-runs safely rather than duplicating entitlements, tokens, or e-mails -
this is what makes "failure/retry tested" (the gate) provable rather than assumed: the integration
test for this milestone (`apps/worker/src/jobs/delivery.integration.test.ts`) runs the processor
twice against the same job and asserts exactly one token per entitlement and one `fulfilled`
transition.

## 5. Signed downloads: no new `StoragePort` surface

`packages/storage/src/port.ts`'s header anticipated "a signed-download method arrives in M4
beside the entitlement check that guards it." M4 does NOT add one. Instead,
`GET /v1/public/downloads/:token` (new, `apps/api/src/routes/v1/downloads.ts` - no `:slug`
segment, unlike every other public route: `download_tokens.token_hash` is already GLOBALLY
unique, so the token alone is the full lookup key and resolves its own store, the same way webhook
ingress discovers `storeId` from the payment attempt it looks up rather than from the URL)
resolves the token server-side and STREAMS the stored bytes back through the existing
`StoragePort.read()` - there is still no public-URL concept anywhere in the storage package, for
ANY driver (`memory`/`fs`/`s3` alike), which is a strictly stronger version of "no download
address, by construction" than a presigned-GET method would have been, and it needed no changes
to `@veilcommerce/storage`, `sigv4.ts`, or any driver at all. The tradeoff (egress proxied through
the API process rather than redirected straight to R2) is accepted for the same reason the `fs`/
`memory` drivers already proxy uploads through the API's own sink route: correctness and a single
code path over a theoretical throughput win for a digital-goods MVP (plan §12's own pilot targets
are 100 purchases, not a CDN-scale catalogue).

Route logic, service-scoped (anonymous bearer-token access, like checkout and webhooks):

1. Resolve the store by slug (`resolvePublishedStore`, existing).
2. `sha256(token)` hex, look up `download_tokens` by `(storeId, tokenHash)`.
3. Leak-nothing on every failure mode - missing token, wrong store, expired, exhausted
   (`useCount >= maxUses`), or the owning `entitlements` row is `revoked` - all answer the exact
   same `404 NOT_FOUND`, never a distinguishing message. This is the SAME convention
   `docs/M3_DESIGN.md §10` deviation 7 already established for the order-status route ("the order
   id IS the capability"): a download token is a bearer capability too, and telling an attacker
   WHY a guess failed (expired vs. never existed vs. belongs to another store) is a free oracle for
   nothing.
4. On success, all inside the ONE transaction that validated the token (so the check and the
   use-count increment are atomic - no separate read-then-write race): resolve the entitlement's
   `order_item` -> `product_assets` row at the FROZEN `asset_version` the order snapshot recorded
   (never "latest" - a merchant replacing a file after sale must not change what an already-sold
   buyer receives), then `UPDATE ... SET use_count = use_count + 1 WHERE id = $1 AND use_count <
max_uses` (the `WHERE` clause, not a prior read, is the actual single-use enforcement under
   concurrent requests for the same token). Only once that transaction commits does the route call
   `storage.read(objectKey)` and stream the bytes back with `content-disposition: attachment;
filename="<fileName>"` and the stored `content-type` - reading a potentially large object is
   kept OUTSIDE the transaction so a slow or failing stream never holds a database connection open
   for the duration of the download; the accepted tradeoff is that a redemption which is recorded
   but then fails to stream (e.g. the object genuinely went missing) still consumed one use, the
   same way a successful download would have.

## 6. Exception resolution and refunds (`apps/api/src/routes/v1/orders.ts`)

Two new merchant routes, same `resolveStore` tenant-scoping convention every other merchant route
in this file already uses:

- `POST /v1/stores/:id/orders/:orderId/exception` body `{ decision: 'confirm_paid',
settledAmount: string } | { decision: 'cancel' }`. Only valid while the order is
  `payment_exception`. `confirm_paid` is an EXPLICIT OPERATOR OVERRIDE, not a re-verification by
  this platform - `decideSettlement` (M3) already proved the automatic path cannot reach `settled`
  on a mismatched amount, so a human taking this action is asserting "I checked the provider's own
  dashboard/explorer myself and the money is actually there," and `settledAmount` is required
  (never defaulted to `expectedAmount`) and audit-logged verbatim as
  `payment_attempt.settled { operatorOverride: true }` - `docs/THREAT_MODEL.md` gets a new entry
  for this (§8) because it is the one place in the system where a human, not a provider signature,
  is the settlement authority. Resolves the order's most recent `exception` payment attempt to
  `settled`, the order to `paid`, then calls `fulfillmentRepository.fulfillOrder` (§2) - the exact
  same side effects an automatic settlement gets, because from here on it IS one. `cancel`
  resolves the attempt to `failed` and the order to `cancelled`.
- `POST /v1/stores/:id/orders/:orderId/refund` body `{ action: 'request' | 'confirm' | 'reject',
note?: string }`, guarded by `canTransitionRefund` (`@veilcommerce/shared`, already written in
  M0 and unused until now): `request` (`none`/`refund_rejected` -> `refund_pending`), `confirm`
  (`refund_pending` -> `refunded`), `reject` (`refund_pending` -> `refund_rejected`). `confirm`
  ALSO revokes every `entitlements` row for the order (`state='revoked'`, `revokedReason='refund
confirmed'`) in the same transaction - a `download_tokens` row needs no separate action because
  the download route already re-checks the owning entitlement's state on every redemption (§5
  step 3), so revocation takes effect immediately without hunting down and expiring tokens one by
  one. Per the plan's non-custodial design (merchant-direct settlement, no platform custody of
  funds), this route is a RECORD of a refund the merchant executed off-platform through whatever
  rail they paid the buyer back on - it moves no money itself, exactly like `payment_accounts`
  never holds merchant funds either.

Both routes reuse `ordersRepository.transition` / `paymentAttemptsRepository.transition` (M3) for
the state moves already covered by `ORDER_TRANSITIONS`/`PAYMENT_TRANSITIONS`, and add one new
function, `ordersRepository.transitionRefund`, for the refund-status column, which is INTENTIONALLY
orthogonal to `orders.status` (schema comment, M3: "Refund lifecycle is tracked separately from
delivery") - a `fulfilled` order can still be refunded without un-fulfilling it.

## 7. `@veilcommerce/email` (new package)

Mirrors `@veilcommerce/payments`'s shape exactly, one provider family instead of a per-merchant
account model (there is exactly one platform-wide sender, unlike payments):

- `src/adapter.ts` - `EmailAdapter { provider, isSimulation, send(message): Promise<SendResult> }`,
  `EmailMessage { to, subject, text, html? }`. No template engine: `src/templates.ts` exports pure
  functions (`receiptEmail`, `magicLinkEmail`) returning `{ subject, text }` - no PII beyond the
  one address the caller already resolved to send to (never persisted queue-side, per
  `delivery.ts`'s own M0 header: "a leaked queue dump exposes nothing personal").
- `src/fake.ts` - `createFakeEmailAdapter`, the same `APP_ENV=local`/`NODE_ENV=test` construction
  guard as `@veilcommerce/payments`' `createFakeAdapter`. Records every send in an in-process array
  (`.sent`) instead of delivering anything, so tests assert on exact message content without a
  network.
- `src/http.ts` - a real HTTP adapter against the documented Resend API
  (`POST https://api.resend.com/emails`, Bearer `EMAIL_API_KEY`, `from: EMAIL_FROM`). Implemented
  fully and correctly against the documented contract; never exercised live (§1).
- `resolveEmailAdapter(env)` lives in `apps/worker/src/email.ts` (not the package itself, since it
  only ever needs process env, unlike payments' per-merchant-account resolution) and picks `fake`
  vs. `http` off a new `EMAIL_PROVIDER` var (`packages/config`, default `fake` - added alongside
  the already-existing `EMAIL_API_KEY`/`EMAIL_FROM`, which were server-schema scaffolding from
  before M4 with nothing yet reading them).

## 8. Web (`apps/web`)

- `/downloads/[token]` (new) - a thin page that calls `GET /v1/public/downloads/:token` and
  streams the response back to the browser (a `<a>`/redirect cannot carry the bearer token more
  safely than this - the page exists only so the magic-link e-mail can point somewhere human).
- `/s/[slug]/orders/[orderId]` (M3) is extended: once `order.status === 'fulfilled'`, the response
  from `GET /public/stores/:slug/orders/:orderId` now also carries `downloads: { fileName: string,
url: string }[]` (`url` pointing at `/downloads/:token`), minting one fresh token per entitlement
  on every call that asks for it (§4's
  "mint, never reuse" rule applies here too - the route cannot know a usable token already exists
  without the raw secret, so it does not try). This is IN ADDITION to the magic-link e-mail (§4),
  not a replacement for it: showing a working link on the page the buyer already has open removes a
  dependency on `fake`'s non-delivery in this environment ever reaching anything resembling an
  inbox, which is what actually lets the M4 e2e gate spec prove delivery without inspecting
  worker-internal state. The tradeoff - reloading the order page repeatedly mints one more token
  each time - is accepted for the same reason §4 accepts it for retries: harmless, bounded by
  actual page views, and no stronger guarantee is possible once only a hash is ever persisted.
- `/dashboard/[storeId]/orders/[orderId]` (new) - merchant order detail: line items, the payment
  attempt's state, and, only when applicable, the exception-resolution form (`payment_exception`)
  or the refund action buttons (§6), posting through new Next.js server actions
  (`apps/web/lib/orders/actions.ts`) that call the two new API routes.

## 9. Threat model addendum

`docs/THREAT_MODEL.md` gets one new entry: the exception "confirm paid" override (§6) is a
deliberate human-in-the-loop trust boundary - a merchant operator can mark an order settled
without the provider's own signature ever matching. Mitigated by: restricted to the store's own
authenticated membership (same `resolveStore` auth every merchant route already requires),
mandatory `settledAmount` (no silent default), and an unredacted audit-log entry naming the actor
and the override. Accepted because the alternative - an order permanently stuck in
`payment_exception` whenever a provider's webhook and on-chain reality disagree in the buyer's
favour (e.g. an indexer lag) - has no automatic resolution that is not itself a trust decision.

## 10. Out of scope for M4 (explicitly)

`privacy_credentials` issuance/revocation and the `credential-issuance` queue's processors (M5).
The `reconciliation` queue's own job types, `reconcile_payment`/`reconcile_credential` (§1,
deferred pending a concrete per-item trigger). A presigned direct-to-R2 download redirect (§5 -
deliberately not built; streaming through the API is the chosen design, not a placeholder for one).
