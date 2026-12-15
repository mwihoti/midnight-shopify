# ADR-0012: Reach object storage through a port, and quarantine assets instead of scanning them

- Status: Proposed (no owner decision was taken; M2 proceeded under the assumptions in Context)
- Date: 2026-12-14
- Deciders: drafted by the M2 implementation from `docs/M2_DESIGN.md` §2 and §3; the project owner
  has not yet confirmed the items under "Required confirmations"
- Related: plan §2 (Cloudflare R2 private bucket), §4 (`product_assets`), §5 (upload intent /
  complete, "file size/type limits, object ownership checks and malware scanning or quarantine
  before delivery"), §6 step 6 (signed URLs, never public objects), §9 (private object storage,
  upload quarantine, least-privilege service credentials), §10 (integration tests against
  R2-compatible private assets), §13 (no paid infrastructure); ADR-0006 (chose R2), ADR-0010 (Vercel
  function limits: 4.5 MB bodies, no streaming, 250 MB bundle); `docs/M2_DESIGN.md`;
  THREAT_MODEL T35-T40

## Context

ADR-0006 already chose "Cloudflare R2 private bucket, short-lived signed URLs (M2/M4)" and plan §11
already names `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. This ADR
does not revisit that choice. It records how M2 implements it, because three constraints pulled the
implementation away from the obvious "call the R2 SDK from the route handler".

**No credentials exist.** No Cloudflare account has been created for this project and no R2 bucket or
token has been issued. The owner was told on 2026-12-14 that the storage decision was the one thing
worth settling before M2 and replied "work on mv 2" without settling it. M2 was therefore built so
that every acceptance-gate check runs with no R2 credentials at all, and so that adding them later is
configuration rather than code.

**The deployment cannot take file bodies.** ADR-0010 put the API inside a Vercel function. Hobby
limits request and response bodies to 4.5 MB, the `app.inject()` bridge reads whole payloads into
memory with no streaming, and the bridge already refuses anything over 1 MiB. A 50 MB digital product
can never pass through `/api/*`. Uploads must go from the browser straight to object storage, which
means presigned URLs.

**Local development, CI and Playwright have no object storage.** A presigned-URL design that only
works against a real S3 endpoint would make the M2 gate unprovable on a developer machine and in CI,
which plan §10 requires it to be.

Separately, plan §5 asks that uploads get "malware scanning or quarantine before delivery". No
malware scanner is available on the free tier: hosted scanning APIs are paid, and ClamAV needs a
persistent process with a signature database, which ADR-0010 rule 6 says this topology does not have.

## Decision

1. **A storage port, not an SDK call.** A new package `@veilcommerce/storage` exports a `StoragePort`
   interface (`createUploadIntent`, `head`, `read`, `delete`) and three drivers: `memory` for unit
   tests, `fs` for `pnpm dev`, CI and Playwright, and `s3` for any S3-compatible endpoint including
   R2 and MinIO. No other package may import an S3 client or build an object URL. `STORAGE_DRIVER`
   selects the driver.

2. **One browser upload flow for every driver.** `createUploadIntent` returns
   `{ method: 'PUT', url, headers, expiresAt, maxBytes }`. The `s3` driver returns a presigned R2 URL
   that the browser PUTs to directly, bypassing the function body limit entirely. The `fs` and
   `memory` drivers return a URL pointing at the API's own `PUT /v1/uploads/:token` sink. The browser
   code is identical in both cases, so the flow exercised in CI is the flow that runs in production
   apart from the endpoint.

3. **The sink is development-only and token-authenticated.** `PUT /v1/uploads/:token` is registered
   only when the active driver is `fs` or `memory`, refuses to start when `APP_ENV=production`, and
   authenticates with an HMAC-SHA256 token over `{ key, maxBytes, contentType, expiresAt, nonce }`
   keyed by `STORAGE_SINK_SECRET`, compared in constant time and accepted once. It is cookie-less, so
   it is exempt from CSRF by an explicit entry, never by a pattern.

4. **SigV4 is implemented in the package, not taken from the AWS SDK.** `@aws-sdk/client-s3` is tens
   of megabytes against ADR-0010's 250 MB bundle limit, for four operations. The implementation is
   verified against the published AWS SigV4 test-suite vectors and against MinIO in an integration
   test.

5. **`memory` and `fs` are refused when `APP_ENV=production`,** in the same spirit as
   `assertNoProductionMoney()`. A production deployment that stored merchant files on a function's
   ephemeral disk would lose them at the next cold start, silently.

6. **The port cannot produce a public URL.** `StoragePort` deliberately has no "get URL" method in
   M2. The signed-download method arrives in M4 together with the entitlement check that guards it,
   so no M2 code path can hand a buyer an address for an object.

7. **M2 verifies bytes and quarantines; it does not scan for malware.** `complete` streams the stored
   object once and checks size against the intent ceiling, computes the SHA-256 that is persisted,
   and requires the file signature to match the declared content type against a nine-entry allowlist.
   Failure deletes the object and leaves a `quarantined` row carrying a machine-readable reason.
   Success produces `verified`, which is the only state that permits publishing. Plan §5's
   requirement is met on its "or quarantine" branch. A real scanner is an M6 item.

8. **Tenant-prefixed keys.** `stores/{storeId}/products/{productId}/assets/{assetId}/v{version}/{safeFileName}`,
   every component server-derived. The merchant filename is sanitised for the key and kept verbatim in
   a column for display.

### Relationship to ADR-0006

This ADR **implements** ADR-0006's object-storage row rather than superseding it. Nothing in ADR-0006
is withdrawn.

| ADR-0006 item                                                                | Status after this ADR                                                                                                                    |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Stack table: "Cloudflare R2 private bucket, short-lived signed URLs (M2/M4)" | Unchanged. R2 stays the production target; this ADR adds the port in front of it and the `fs`/`memory` drivers behind it for development |
| "Short-lived signed URLs"                                                    | Deferred to M4 as ADR-0006 itself says; M2 deliberately ships no download URL at all                                                     |

ADR-0010's follow-up "M4 downloads: signed-URL redirects, never a body through `/api/*`" is the
reason uploads are direct-to-storage here too, and remains the rule for M4.

## Consequences

Positive:

- The M2 acceptance gate is provable with no cloud account: `pnpm test`, the integration suite and the
  Playwright gate spec all run on the `fs` driver.
- Production uploads never touch the Vercel function, so the 4.5 MB body limit and the bridge's
  missing streaming stop being a constraint on product size.
- Swapping R2 for S3, B2, Tigris or MinIO is an endpoint change; the test suite proves the driver
  against MinIO already.
- The quarantine state machine and the `verified` publish gate exist from M2, so M4 can require a
  state rather than retrofitting one.
- No AWS SDK in the bundle.

Negative:

- **Hand-written SigV4 is security-relevant code we now own.** A signing bug is a broken upload or, in
  the worst case, a URL that grants more than intended. It is covered by vector tests and a live MinIO
  test, but it is still ours to maintain.
- **The `fs` sink is a second upload code path** that exists only to make local development possible.
  It is a route that accepts bytes with no session, guarded by an HMAC and three refusals. That is
  attack surface in exchange for a provable gate.
- **Uploads are capped at 1 MiB in local development and CI** because the sink goes through the
  ADR-0010 bridge, while production allows 50 MiB. The two environments differ in a user-visible way,
  and a bug that only appears on large files will not be caught locally.
- **No malware scanning.** A signature-correct PDF carrying a malicious payload is accepted, stored
  and, from M4, delivered to buyers. This is the honest residual risk of the decision and it must be
  stated in the pilot's known limitations, not buried.
- **Versions are not gapless.** An abandoned upload intent burns a version number, because the key
  has to be fixed before the bytes are PUT.
- **Object storage has no backup story yet.** Deleting a store cascades its database rows; the objects
  are not reaped. An orphan sweep is an M6 item.

Neutral:

- `STORAGE_DRIVER` defaults to `fs`, so a developer who clones the repository gets working uploads
  with no configuration.
- The `R2_*` variables become conditionally required rather than always required, which is a
  loosening of the M0 schema that only applies when `STORAGE_DRIVER` is not `s3`.
- MinIO is added to `infra/docker-compose.yml` as an optional service bound to `127.0.0.1` with
  dev-only credentials.

## Alternatives considered

| Alternative                                           | Why not (now)                                                                                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Upload through the API and have it forward to R2      | ADR-0010: 4.5 MB Hobby body limit, no streaming in the `inject()` bridge, 300 s function ceiling. Caps digital products at a few megabytes and doubles every byte of egress          |
| Use `@aws-sdk/client-s3` instead of hand-rolled SigV4 | Tens of megabytes against a 250 MB bundle limit for four operations; adds a large transitive tree to a public repository. Reconsider if signing proves troublesome                   |
| Vercel Blob instead of R2                             | ADR-0006 already chose R2 and plan §11 names the variables; Blob's free allowance is smaller and it would tie asset storage to the one platform ADR-0010 already warns about pausing |
| Store bytes in Postgres (`bytea` or large objects)    | Neon free tier is 0.5 GB; blobs in rows wreck backup and connection economics; no presigning, so the body-limit problem returns                                                      |
| Require R2 credentials for development and CI         | Makes the acceptance gate unprovable without a cloud account, against plan §10; would put a live token in CI secrets for a public repository                                         |
| Run ClamAV as a scan step before `verified`           | Needs a persistent process and signature updates; ADR-0010 rule 6 says this topology has no such host. Deferred to M6 with the state machine already in place                        |
| Skip quarantine and mark uploads usable immediately   | Plan §5 and §9 require one of scanning or quarantine; and without a state gate, publishing could expose an unverified or truncated object                                            |

## Required confirmations

- [ ] Project owner creates a Cloudflare account and an R2 bucket for the pilot, or names a different
      S3-compatible endpoint, and confirms it stays within a free allowance (plan §13).
- [ ] Project owner confirms the R2 API token is scoped to object read/write on that one bucket, with
      no bucket-administration and no public-access permission (plan §9, RUNBOOK §12).
- [ ] Project owner accepts that the pilot performs **no malware scanning**, and that this appears in
      the pilot's known limitations before any real merchant uploads a file.
- [ ] Project owner confirms 50 MiB is an acceptable maximum product file for the pilot.
- [ ] Project owner decides whether hand-written SigV4 stays, or whether the AWS SDK is acceptable
      despite the bundle cost.

## Follow-ups

- **M4:** add the signed-download method to `StoragePort`, gated behind the entitlement check, and
  decide whether delivery requires a scanner verdict in addition to `verified`.
- **M6:** a real scanner (`ASSET_SCANNER`), an orphan-object sweep for deleted stores and expired
  `pending` rows, object-storage backup and restore in the recovery drill, and raising CSP out of
  report-only with the R2 origin in `connect-src`.
- **M6:** per-merchant storage quotas; nothing limits total bytes per store today beyond the
  ten-assets-per-product cap.
- Revisit the 1 MiB local cap if the bridge ever gains streaming, so local and production limits match.
