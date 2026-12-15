# M2 report: products, private files and the public storefront

Date: 2026-12-15. Plan reference: `docs/BUILD_MVP_PLAN.md` §8 (M2 scope and gate), §13 (a report is
required before M3). The implementation contract is `docs/M2_DESIGN.md`; the one new decision is
ADR-0012 (object storage behind a port, and quarantine instead of malware scanning).

**M2 acceptance gate (plan §8): a merchant uploads a PDF and publishes; a public buyer sees the
product but cannot download it without purchase.** §3 is the evidence.

Legend: **VERIFIED** = run on the development machine with the stated result. **NOT DONE** = stated
reason. Counts are copied from the tool output of the run named in each row.

## 1. What M2 delivered

| Area                  | State at M2                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Products              | Per-store catalogue with slug, title, description, status (`draft → published → archived`, the store's own transition style) and an exact integer price. Prices are `bigint` minor units in PostgreSQL and decimal strings on the wire; no float touches a price anywhere. The currency comes from the store, never from the request body.                                                                                                                   |
| Private files         | `packages/storage`: one `StoragePort` with three drivers — `memory`, `fs` (bytes through the API's own dev sink) and `s3` (presigned PUT straight from the browser). SigV4 query presigning is written by hand with `node:crypto`; there is no AWS SDK, which keeps the function bundle under Vercel's 250 MB limit. **The port has no public-URL getter at all.**                                                                                           |
| Upload lifecycle      | `upload-intent` allocates a version and a `pending` row and signs a PUT for exactly the declared size; the browser PUTs the bytes; `complete` re-reads the stored object and checks size, SHA-256 (persisted) and file signature against the declared type. A failure deletes the object and records `quarantined` with a machine-readable reason. Only a `verified` asset may be published; at most 10 assets per product, 50 MiB each.                     |
| Public catalogue      | `GET /v1/public/stores/:slug` (extended with a first page of products), `/products`, `/products/:productSlug` and `POST /cart/quote`. Published-only, and the predicate is hard-coded in the repository rather than passed in. Public bodies carry no ids of any kind — not as fields, and not inside the opaque `nextCursor`, which is keyed on `(created_at, slug)` for exactly that reason.                                                               |
| Cart                  | A public, non-`HttpOnly` `vc_cart` cookie carrying product **slugs** and quantities only — no price, no id, no total. Every total comes from the quote endpoint, recomputed from the stored price of a currently-published product. A cookie that fails its schema is discarded rather than repaired, and a cookie naming another store is not adopted. M2 takes no money.                                                                                   |
| Tenant isolation      | Migration `0006_catalog_assets_public_scope.sql` adds **RESTRICTIVE** RLS policies keyed on `app.scope_kind` to the 11 tables a public page must never read. The existing policies are PERMISSIVE and OR-combine, so one more permissive policy could only widen access; a restrictive one denies whatever else matches. `withPublicStoreScope` sets `public_catalog`, `withUserScope` sets `tenant`, and an unset value fails closed (`NULL <> …` is NULL). |
| Public asset metadata | The public product page needs a file's name, size and type. It gets them from the SECURITY DEFINER projection `veilcommerce_published_asset_metadata`, which returns three display columns and filters on `veilcommerce_current_store_id()` as well as its argument — so a transaction scoped to store A cannot pass store B's id. The alternative (opening a tenant scope inside a public handler) was rejected: it reopens the hole the policy closes.     |
| Database              | 18 tables, 7 migrations. 0006 also adds the asset state machine (`pending → verified \| quarantined`), its CHECK constraints, the `audit_events` org-member insert policy and two further SECURITY DEFINER functions.                                                                                                                                                                                                                                        |
| Web (`apps/web`)      | Dashboard product list, create and edit pages with publish/unpublish/archive; the file panel with a browser upload island (a client component, because a server action cannot read a `File` and Next's 1 MB action limit would refuse a real product file); storefront grid, product page and cart.                                                                                                                                                          |
| Operations            | `RUNBOOK.md` §12 (driver choice, the dev sink, local MinIO, R2 setup, the key layout, verification-not-scanning), §7.3–§7.4 rotation, §8 and §9 rows for the bucket, and the M2 gate added to the §10.1 post-deploy list. `infra/docker-compose.yml` gained a `storage` profile with MinIO.                                                                                                                                                                  |

Not in M2, deliberately (design §10): **any way at all to download an uploaded file** — M2 ships no
code path that returns asset bytes or an address for them, to anyone; checkout, payments, orders,
entitlements, malware scanning, product images or variants, search, and the invitation and roster UI.
The worker, the privacy issuer and anything that proves on chain remain undeployed.

## 2. Design deviations

Every departure from `docs/M2_DESIGN.md` is listed in that document's §11 (41 items across waves A, B
and the close-out) and the section text was corrected in place. The ones that changed behaviour
rather than wording:

- the presigned PUT **signs `content-length`** with the exact declared size, so an oversized body is
  refused by the storage endpoint itself rather than accepted and cleaned up later;
- `403 TENANT_SCOPE_VIOLATION` is now used deliberately, for an asset that is visible to the caller
  but hangs off a different product of the **same** store; everything invisible stays a 404;
- quarantine deletes the stored bytes **before** marking the row, accepting an orphan object if the
  delete throws rather than a `pending` row pointing at hostile bytes;
- `QUARANTINE_REASONS.size_mismatch` is unreachable in M2 and is kept only for M6;
- the public catalogue cursor is keyed on the slug, not the product id (§11 item 38);
- `RATE_LIMIT_MAX` was added to the API env (§11 item 37).

## 3. Acceptance gate evidence

The gate is asserted at three levels, and the strongest assertion is a negative one.

- **`apps/web/e2e/m2-catalogue.spec.ts`** — one serial Playwright test that is the gate verbatim. A
  merchant registers, creates a store and a product, and: (a) publishing without a file answers
  `422` and the product stays `Draft`; (b) an **ELF binary named `.pdf`** is quarantined, the panel
  explains why, and the publish precondition is still unmet; (c) a real 607-byte PDF is verified and
  the product publishes; (d) an anonymous buyer in a clean browser context sees the product, its
  price and its file's name, size and type, **and the rendered page source is searched for
  `stores/`, `/v1/uploads`, `upload-intent`, `.veilcommerce`, `r2.cloudflarestorage`, `object_key`,
  `objectKey` and the file's SHA-256 — none may appear.** That grep is the gate: there is no
  download, because there is no address to download from.
- **`apps/web/e2e/m2-tenancy.spec.ts`** — merchant B reaches nothing of merchant A's by any route:
  the product dashboard URL, a draft product address, an upload intent and a complete call all answer
  `404`, never `403`.
- **`apps/api`'s three M2 integration suites** (`products`, `assets`, `public-catalog`) against a live
  PostgreSQL, covering the state machine, the version counter, the 10-asset ceiling, the quarantine
  reasons, cross-tenant reads and writes, the public 404s for draft and archived, forged cursors and
  the server-computed quote.

## 4. Verification

Infrastructure: `docker compose -f infra/docker-compose.yml ps` → `postgres`, `redis` and (profile
`storage`) `minio` healthy on 127.0.0.1. **No test suite was pointed at the Neon database.**

| Command                                                                  | Result                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm turbo run lint typecheck`                                          | VERIFIED: 38/38 tasks                                                                                                                                                                                                                                                                  |
| `pnpm turbo run test --concurrency=1`                                    | VERIFIED: 24/24 tasks, **1167 tests passed, 8 skipped** (the skips are the MinIO suite, run separately below): contracts 24, shared 123, config 67, midnight 13, payments 3, storage 153, db 43, ui 49, commerce 7, privacy-issuer 19, payments-hushh 214, worker 22, api 155, web 275 |
| `STORAGE_TEST_S3_* … vitest run src/s3.integration.test.ts` (live MinIO) | VERIFIED: **8/8**, including "enforces the byte ceiling at the edge: N bytes stores, N+1 is refused and stores nothing"                                                                                                                                                                |
| `pnpm format:check`                                                      | VERIFIED: "All matched files use Prettier code style!"                                                                                                                                                                                                                                 |
| `CI=1 pnpm test:e2e` (Playwright, production `next start`)               | VERIFIED: **16/16 passed in 25.7 s**, no flakes and no `RATE_LIMITED` line in the server log                                                                                                                                                                                           |
| Migration 0006 on a fresh scratch database                               | VERIFIED: "ok - 7 migration(s) recorded"; `drizzle-kit check` → "Everything's fine"; a dry `generate` into a throw-away `--out` → "No schema changes, nothing to migrate" (so 0006 is not followed by a duplicate 0007)                                                                |
| `pg_policies` for the 11 RESTRICTIVE policies                            | VERIFIED: all 11 present with `permissive = RESTRICTIVE`                                                                                                                                                                                                                               |
| `pg_proc` for `veilcommerce_scope_kind`                                  | VERIFIED: `prosecdef = t`, `provolatile = s`, `proconfig = {search_path=public, pg_temp}`, EXECUTE granted to the two app roles and revoked from `PUBLIC`                                                                                                                              |
| Hosted-URL guard in `db.integration.test.ts`                             | VERIFIED: a `neon.tech` URL and a non-loopback host are both refused before a connection is opened                                                                                                                                                                                     |

Two checks were run as deliberate mutation tests rather than as assertions, because an assertion that
cannot fail is not evidence:

- removing the signed `content-length` from the presign made **exactly the three** new byte-ceiling
  assertions fail, and nothing else;
- restoring the old handler ordering (capability before authorisation) made the new cross-tenant
  assertion fail with `503` where `404` was expected, in all three asset routes.

## 5. Problems found and fixed during M2

| Problem                                                                                                                                                                                                                                                                                    | Resolution                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A 503 confirmed that a foreign store exists.** All three mutating asset handlers checked the storage capability before authorisation, so a cross-tenant caller got `503 storage_not_configured` instead of the byte-identical `404`.                                                     | Reordered to identity → visibility → role → capability, with a regression assertion per route and a mutation check proving it bites.                                                                                                                                                                                                                                   |
| **The presigned PUT did not cap the body.** Wave A signed only `content-type` and documented that a query-presigned PUT "cannot refuse an oversized body at the edge". That is wrong, and it let any intent holder fill a free-tier bucket.                                                | `content-length` is signed with the exact declared size. Verified against real MinIO: exact → 200, one byte over → `403 SignatureDoesNotMatch`. `UploadIntent.headers` still carries only `content-type`, because `Content-Length` is a forbidden header name for `fetch`.                                                                                             |
| **A public response carried a product id inside `nextCursor`.** The grid dropped the id from `items` and then handed the same id back base64url-encoded, so the "no ids of any kind" rule the code states about itself was false.                                                          | The public keyset is now `(created_at, slug)`; `(store_id, slug)` is unique and every slug on the page is already public. The merchant list still keys on the id.                                                                                                                                                                                                      |
| **A design contradiction that would have reopened the hole it was closing.** §6 wanted public asset metadata while §5.2's restrictive policy makes `product_assets` unreadable from a public transaction. The first fix proposed was to open a tenant scope inside the public handler.     | Rejected. §5.2.1 adds a SECURITY DEFINER projection instead — and the first draft of **that** was insecure too, filtering only on the caller-supplied store id, which under a definer function would have let any scope read any tenant's catalogue. The shipped body also filters on the scope's own store id.                                                        |
| **The API suite failed 2 runs in 3** with `tuple concurrently updated` (SQLSTATE XX000), because migration 0001's `ALTER ROLE … BYPASSRLS` touches cluster-wide `pg_authid` and parallel vitest files migrate their own scratch databases.                                                 | A per-database advisory lock **plus** a bounded retry with jittered backoff. The first fix was wrong: it assumed advisory locks are cluster-wide. A probe proved otherwise (two handles on different databases both acquired the same key, because the database OID is in the lock tag). 6 concurrent migrations now all succeed; the suite passed 4 consecutive runs. |
| **`NEXT_PUBLIC_API_BASE_URL=http://localhost:4000` in `.env.example`.** Harmless through M1, which made no browser API calls; M2's upload island made every upload fail with "the server could not be reached".                                                                            | Unset by default, with the reason written down: another origin breaks every browser island, because the upload POSTs carry cookies and the CSRF guard requires `Sec-Fetch-Site: same-origin`.                                                                                                                                                                          |
| **The e2e suite was order-dependent.** With the API in-process and no platform client-IP header locally, every server-rendered call is keyed by the loopback peer, so a whole run shared one 120/min bucket; a 429 surfaced as a 500 page. Two specs failed and one needed three attempts. | `RATE_LIMIT_MAX` (default 120, bounded 1..1 000 000) and `playwright.config.ts` raising it for its own server only. Production behaviour is unchanged; the run went from "2 failed, 1 flaky, 3.4 min" to "16 passed, 25.7 s".                                                                                                                                          |
| **MinIO is no longer anonymously pullable** from Docker Hub (`401 UNAUTHORIZED` on the manifest for both `minio/minio` and `minio/mc`), so the `storage` profile could not start from a clean cache.                                                                                       | Pinned to Bitnami's archived build by digest; the separate `mc` job is gone because that image is unpullable too and the server creates its own private bucket. The volume-reset recipe is in the compose header.                                                                                                                                                      |
| **The landing page claimed "M1 in progress"** for the whole of M2.                                                                                                                                                                                                                         | The badge is derived from the `MILESTONES` table the roadmap beneath it already renders, with a test pinning it.                                                                                                                                                                                                                                                       |
| **CI could fail on a cold Postgres and never locally** — found after the M2 push, by reading the CI history rather than by a local run. See §5.1.                                                                                                                                          | `isConcurrentCatalogueUpdate` narrowly retries SQLSTATE 23505 on `pg_authid_rolname_index`, next to the XX000 retry that already existed for the sibling race.                                                                                                                                                                                                         |
| **`pnpm db:migrate` deadlocked on every target**, including a developer's own database — an M2 regression that no suite could see, because every suite that migrates passes `max: 3`. See §5.2.                                                                                            | `migrate.ts` builds a `MIGRATION_MIN_POOL` pool, and `runMigrations` now refuses a smaller one with a message naming the cause instead of hanging.                                                                                                                                                                                                                     |

### 5.1 The cluster-wide role race (found after the push)

CI on `54fc052`, the final M1 commit, **failed** — which the M1 report does not say, because it was
written against the preceding commit's green run and the report commit's own run was never read.
`@veilcommerce/api#test` died on:

```
duplicate key value violates unique constraint "pg_authid_rolname_index"
DETAIL:  Key (rolname)=(veilcommerce_app) already exists.
where:   SQL statement "CREATE ROLE veilcommerce_app NOLOGIN NOINHERIT"
```

Each API integration suite does `CREATE DATABASE` and migrates it, and vitest runs those files in
parallel workers. The migration advisory lock covers **one database** — PostgreSQL puts the database
OID in the lock tag — while `pg_authid` is shared by the whole **cluster**. Migration 0001's
`IF NOT EXISTS (SELECT 1 FROM pg_roles …) THEN CREATE ROLE` is therefore a check-then-act across
databases: on a cluster where the roles do not exist, every database passes the check and all but one
fail with 23505. The existing retry predicate covered the sibling `ALTER ROLE` race (XX000, "tuple
concurrently updated") but not this one.

**Why no local run could ever have caught it.** A developer machine created those roles long ago, so
the `IF NOT EXISTS` short-circuits and nothing races. The failure needs a cold cluster, which is
exactly what a CI Postgres service is — and M2 took `apps/api` from one migrating integration suite
to four, raising the odds without changing the local result.

Reproduced in a disposable `postgres:17` container, N databases migrated concurrently:

| Cluster            |   N | Before the fix | After the fix |
| ------------------ | --: | -------------- | ------------- |
| cold (no roles)    |   4 | **3 failed**   | all 4 passed  |
| warm (roles exist) |   4 | all 4 passed   | all 4 passed  |
| cold (no roles)    |   8 | not measured   | all 8 passed  |
| cold (no roles)    |  12 | not measured   | all 12 passed |

The predicate is unit-tested in `packages/db/src/migrator.test.ts` and both halves were
mutation-checked: dropping the 23505 clause fails the race test, and widening it to every unique
violation fails the test that a genuine duplicate in a data migration must still fail loudly on the
first attempt. The M2 push's own CI run passed this step — the race is probabilistic, and that run
won the coin flip the M1 run lost.

### 5.2 `pnpm db:migrate` deadlocked (found after the push)

The CI run for the M2 push did not fail — it was **cancelled at the 30-minute job timeout**, having
spent roughly 22 minutes on the `Database migrations run against a fresh PostgreSQL` step. Every step
before it, including the full test suite, had passed.

M2 gave the migrator an advisory lock, and `migrateOnce` holds it on a connection taken out of the
pool with `reserve()`. Drizzle then asks the _same_ pool for a connection to apply the batch. In a
`max: 1` pool that connection is the one the lock is sitting on, so the migration waits for it
forever — and because nothing is in flight, neither `statement_timeout` nor the `lock_timeout` the
migrator sets can abort it. `migrate.ts` passed exactly `max: 1`.

**Why no test could have caught it.** Every suite that calls `runMigrations` builds its handle with
`max: 3`; `max: 1` appears only in `migrate.ts` and in callers that never migrate (`seed.ts`, the
login-role and readiness checks). The one broken caller is a CLI script no test runs. It was also not
CI-specific: against the already-migrated local dev database it printed its target line and then hung
just the same, so `pnpm db:migrate` was broken for ordinary development from the moment M2 landed.

| Target                           | Before          | After                  |
| -------------------------------- | --------------- | ---------------------- |
| cold `postgres:17` container     | hung past 180 s | **1.95 s**, 7 recorded |
| same container, second run       | —               | idempotent, 7 recorded |
| `pnpm db:seed` twice, as CI does | —               | both exit 0            |
| local dev database               | hung past 45 s  | **0.91 s**, 7 recorded |

Fixed in two places, because the caller was only half the problem: `migrate.ts` now asks for
`MIGRATION_MIN_POOL`, and `runMigrations` refuses any smaller pool outright with a message naming the
cause. A deadlock is indistinguishable from a slow migration, which is how it cost a 30-minute CI job
and a long diagnosis; the next caller that gets it wrong gets a sentence instead. Mutation-checked:
removing the guard fails both refusal tests.

Residual risks accepted for M2 and recorded in `docs/THREAT_MODEL.md`: **no malware scanning** (T35 —
a signature-correct file carrying a malicious payload is accepted and stored, and from M4 would be
delivered); no storage quotas or usage metering (T36); no reconciliation between the bucket and
`product_assets` in either direction (T37); and the per-instance rate limiter carried over from M1
(T34).

## 6. Deployment state

Unchanged from M1 in topology, and **not yet reconfigured for M2**: the Vercel project's only
variable is `DATABASE_URL`, so the deployment would run with the default `fs` driver, which
`assertDurableStorage` refuses outside `APP_ENV=local` (Vercel defaults to `sandbox`).

That refusal is deliberately **not** fatal. `resolveApiStorage` never throws: it returns an
unconfigured storage carrying a non-secret reason, the four asset routes answer `503` naming the
variable to set, and everything else — pages, auth, stores, products, the public catalogue, the cart
— keeps working, the same shape as `/ready` reporting `redis: "not-configured"`. So a deploy without
the storage variables comes up healthy and is simply unable to accept a file, which also means no
product can be published (publishing requires a `verified` asset). An `apps/api` integration test
asserts exactly that split.

Two owner steps are therefore needed before the deployment can demonstrate the M2 gate: set the
storage variables of RUNBOOK §10.1, and apply migration 0006 to Neon through the direct endpoint.

| Step                                                        | State                                                                         |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Migration 0006 applied to Neon                              | **NOT DONE** — owner step, needs the direct endpoint (RUNBOOK §10.2)          |
| `STORAGE_DRIVER=s3` and the four `R2_*` variables in Vercel | **NOT DONE** — owner step, needs an R2 bucket and a bucket-scoped token (§12) |
| M2 gate on the live deployment                              | **NOT DONE** — see §7                                                         |

## 7. Open items for M3

1. **The M1 live-check item is still open and now covers M2 too.** Every `*.vercel.app` host times
   out at TCP connect from this network, so no part of M1 or M2 has been exercised against the
   production deployment. The gate evidence in §3 rests on local suites only. The owner should run
   the RUNBOOK §10.1 post-deploy list, which now includes the M2 gate, from an unrestricted network.
2. **Rotate the Neon owner password** (pasted into a chat on 2026-12-12; RUNBOOK §10.2).
3. **ADR-0011 is still Proposed** — the identity provider was never a recorded decision.
4. **ADR-0012 is Proposed** and carries five unchecked owner confirmations, including R2 as the
   bucket and quarantine-without-scanning as the pilot posture. Until they are checked, the storage
   choice is an assumption this milestone made, not a decision the owner took.
5. Set the storage variables and apply 0006 before the next deploy (§6).
6. Storage quotas and usage alerting before the R2 free tier can be exceeded quietly (T36).
7. Bucket/row reconciliation and a restore drill that brings both stores to the same point in time
   (T37, RUNBOOK §8 and §12).
8. The Playwright job in CI is still advisory (`continue-on-error: true`) until M6.
9. A shared rate-limit store, which needs Redis and therefore paid infrastructure (T34).
10. **Read the CI run for every pushed commit, not just the last green one** — the race in §5.1 sat
    unnoticed in the M1 history because the report was written against the previous commit's result.
11. A cold-cluster concurrent-migration test. §5.1 is pinned by a unit test of the retry predicate
    and by a reproduction recorded here, but nothing in the suite actually migrates N fresh databases
    at once, because the local cluster always has the roles already. It would need a disposable
    container, in the style of the `STORAGE_TEST_S3_*` opt-in suite.
