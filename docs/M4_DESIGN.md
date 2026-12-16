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
