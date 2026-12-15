# @veilcommerce/storage

Object storage port, three drivers, tenant-prefixed keys, the byte-signature allowlist and a
hand-written AWS SigV4 for VeilCommerce (M2 design §2 and §3, ADR-0012). Consumed as TypeScript
source (`exports` point at `src/index.ts`).

**Asset bytes are reached only through this package.** No other package may import an S3 client or
construct an object URL.

**The port deliberately cannot produce a download address.** `StoragePort` has no public-URL or
signed-URL getter in M2; the signed-download method arrives in M4 _beside_ the entitlement check that
guards it, so no M2 code path can hand anyone an address for an object (ADR-0012 decision 6). The
contract test `src/create-storage.test.ts` asserts that no member of a built port has `url` in its
name.

## Quick start

```bash
# from the repo root
pnpm --filter @veilcommerce/storage test        # unit tests; the MinIO test skips cleanly
pnpm --filter @veilcommerce/storage typecheck
```

```ts
import { buildAssetObjectKey, checkSignature, createStorage } from '@veilcommerce/storage';

// apps/api maps env to these options; this package never imports @veilcommerce/config.
const storage = createStorage({
  driver: 'fs',
  appEnv: 'local',
  root: '.veilcommerce/assets',
  sink: {
    baseUrl: 'http://127.0.0.1:3000/api/v1/uploads',
    secret: process.env.STORAGE_SINK_SECRET!,
  },
});

const key = buildAssetObjectKey({ storeId, productId, assetId, version, fileName });
const intent = await storage.createUploadIntent({ key, contentType, sizeBytes });
// -> { method: 'PUT', url, headers, expiresAt, maxBytes }; the browser PUTs the bytes itself.
```

## Drivers

| Driver   | Used by                           | Upload target                                   | Durable |
| -------- | --------------------------------- | ----------------------------------------------- | ------- |
| `memory` | unit tests                        | in-process sink route                           | no      |
| `fs`     | `pnpm dev`, Playwright, CI        | sink route, bytes under `.veilcommerce/assets/` | no      |
| `s3`     | any deployment with R2 configured | R2 presigned `PUT`, direct from the browser     | yes     |

`createStorage(options)` is a plain factory mirroring `createHushhAdapter(opts)`. There is no DI
container and none may be introduced.

### The production guard

`memory` and `fs` are allowed **only** when the caller passes `appEnv: 'local'` or `'test'`. Anything
else throws `403 FORBIDDEN` naming `STORAGE_DRIVER`, the two permitted `APP_ENV` values and the fix
(`STORAGE_DRIVER=s3` plus the four `R2_*` variables). A deployment that stored merchant files on a
function's ephemeral disk would lose them at the next cold start, silently - the same spirit as
`assertNoProductionMoney()`.

Both non-durable ports carry `NON_DURABLE_STORAGE_LABEL` (`src/labels.ts`, in the
`SIMULATED_HUSHH_LABEL` style). That module has **no imports**, so the production path never pulls a
development driver into the bundle; `isNonDurableStorage(value)` is the structural check, and
`describeStorage(port)` is the non-secret summary for a startup log line or `/ready`.

`STORAGE_DRIVER=s3` with any `R2_*` variable missing throws at construction, naming the variable.

## The upload flow, identical for every driver

1. `createUploadIntent` returns `{ method: 'PUT', url, headers, expiresAt, maxBytes }`.
2. The browser PUTs the bytes to `url` with `headers` verbatim - to R2 under `s3`, to the API's own
   `PUT /v1/uploads/:token` sink under `fs`/`memory`. The browser code is identical either way, so
   the flow exercised in CI is the flow that runs in production apart from the endpoint.
3. The server calls `head()` and `read()`, hashes and sniffs, then marks the asset `verified` or
   `quarantined` (design §3.4). `read()` returns a stream; the port never interprets bytes.

### The development sink (`fs` / `memory` only)

`PUT /v1/uploads/:token` exists because a Vercel function cannot take file bodies (ADR-0010: 4.5 MB
limit, no streaming in the `inject()` bridge) and because local development, CI and Playwright have
no object storage. It is a **development affordance** and is documented as one in `apps/api/routes.md`.

The token is HMAC-SHA256 over `{ key, maxBytes, contentType, expiresAt, nonce }` keyed by
`STORAGE_SINK_SECRET` (minimum 32 characters):

- the signature covers the **encoded** payload string, so a verifier never re-serialises attacker
  input and canonicalisation cannot drift between mint and verify;
- it is compared with `crypto.timingSafeEqual`;
- signature is checked **before** the nonce, so a forged token cannot burn a real one;
- a forged or malformed token is `401 UNAUTHENTICATED` (`details.reason`: `malformed`,
  `invalid_signature`, `expired`), a replay is `409 CONFLICT` (`nonce_replayed`);
- `createInMemorySinkNonceRegistry()` is per-process, exactly like the M1 rate limiter. That is
  correct for one `pnpm dev` process or one test run and is **not** a replay defence across
  instances; the sink only ever runs with `APP_ENV=local`/`test`, where there is one process. Pass
  your own `SinkNonceRegistry` to change that.

A sink token embeds the object key, so **a token is as sensitive as a key**: never log either
(THREAT_MODEL T17).

## Byte ceilings

Ceilings are enforced by the driver, not only by the caller:

- `createUploadIntent` clamps the requested `maxBytes` **down** to the driver's configured maximum,
  never up, and refuses an intent whose declared size already exceeds it;
- the `s3` presigned `PUT` **signs** `content-length` with the declared size, so the endpoint refuses
  a body of any other length (see below);
- the sink enforces the token's `maxBytes` against the **streamed** length, chunk by chunk, so a liar
  in `content-length` cannot force an unbounded read;
- `read()` aborts past `maxAssetBytes` instead of returning the extra bytes.

`MAX_ASSET_BYTES` defaults to 50 MiB and `MAX_SINK_UPLOAD_BYTES` to 1 MiB (the ADR-0010 bridge
limit), so an upload is capped at 1 MiB in local development and CI while production allows 50 MiB.
That difference is a known, accepted cost of the sink (ADR-0012, Consequences).

### The `s3` presigned PUT refuses a wrong-sized body at the edge

The presigned `PUT` signs **both** `content-type` and `content-length`, with `content-length` set to
the exact `sizeBytes` the intent declared, so `X-Amz-SignedHeaders` is
`content-length;content-type;host`. SigV4 covers every name in `SignedHeaders`: the endpoint
recomputes the signature from the `Content-Length` it actually received, so a body of any other
length - one byte over, one byte under, a gigabyte - fails verification with `SignatureDoesNotMatch`
and **nothing is stored**.

How the three parties divide the work:

- **the signature pins the length** - the server decides it when it mints the intent, and it cannot
  be changed without the signing key;
- **the browser supplies it** - `Content-Length` is a [forbidden header name], so `fetch` refuses to
  set it and derives it from the body instead. A correctly sized file therefore passes with no
  client cooperation at all, and `intent.headers` deliberately carries only `content-type`: putting
  `content-length` in a header bag handed to `fetch` would have it silently dropped, not honoured;
- **the endpoint refuses a mismatch** - before the object exists, so no stored bytes and no billed
  egress to read them back. That matters because plan §13 caps this project at free tiers: without
  it, anyone holding a valid intent could PUT gigabytes into the bucket and we would only find out
  at `complete`.

[forbidden header name]: https://developer.mozilla.org/en-US/docs/Glossary/Forbidden_request_header

Honest limits of the edge check:

- it stops the bytes being **stored**, not being **sent**. A client can still push an oversized body
  onto the wire and have it rejected; ingress to R2 is free, so the cost that mattered is the one
  this closes.
- `head()` and `read()` still re-check on the way back in, and `complete` still quarantines on the
  stored size. A presign is only as tight as the size the caller declared, and an object could reach
  the bucket another way (an out-of-band write, an intent signed under an older, larger ceiling).
  Defence in depth, not redundancy.
- a non-durable driver's sink is unaffected: it enforces `maxBytes` against the streamed length
  chunk by chunk, which is the equivalent guarantee for a body the API itself receives.

The MinIO integration test proves the whole thing end to end: PUT exactly `N` bytes against an intent
signed for `N` (stored), then `N + 1` and `N - 1` bytes against the same declaration (both refused,
with `head()` returning `null` afterwards).

## Keys

```
stores/{storeId}/products/{productId}/assets/{assetId}/v{version}/{safeFileName}
```

Every component is server-derived; `storeId` and `productId` come from the resolved scope, never from
a request body. Including `assetId` makes the scheme collision-free across tenants, which
`product_assets.object_key`'s global uniqueness requires.

`sanitizeFileName` reduces the merchant filename to `[A-Za-z0-9._-]`, collapses runs, trims to 128
characters and falls back to `asset`. It also strips leading dots and refuses a name made only of
dots, so a sanitised name can never be `.`, `..` or a hidden file. The original filename is kept
verbatim in `product_assets.file_name` for display.

`isSafeObjectKey` is the looser check every driver applies (seed data uses plain keys): no empty
segment, no `.`/`..` segment, no absolute path, no backslash, no NUL, 1024 bytes maximum. The `fs`
driver additionally re-resolves the path and re-checks it against the root, so a key cannot escape
the root even if that check is ever loosened.

## Accepted types and the sniffer

The nine-entry allowlist of design §3.5 lives in `src/signatures.ts` as data
(`ASSET_CONTENT_TYPES`, `SIGNATURE_RULES`, `assetContentTypeSchema`), so a test can sweep every
entry. `checkSignature(contentType, sample)` returns `{ ok: true }` or
`{ ok: false, reason }` with a machine-readable `QuarantineReason`.

`text/plain` and `text/markdown` have no signature and are verified by decoding instead.
`checkSignature` validates the 64-byte sample in **streaming** mode, so a multi-byte character cut by
the sample boundary is not a failure; the whole body still has to decode, which is what
`createUtf8StreamValidator()` is for - feed it every chunk during the one-pass read and call
`finish()`.

**This is byte verification, not malware scanning.** A signature-correct PDF carrying a malicious
payload passes. A real scanner is an M6 item. No document may describe M2 as scanning for malware.

## SigV4

`src/sigv4.ts` implements query presigning (for `PUT`) and header signing (for `GET`/`HEAD`/`DELETE`)
with `node:crypto` only. `@aws-sdk/client-s3` is tens of megabytes against ADR-0010's 250 MB bundle
limit for four operations (ADR-0012 decision 4). This is security-relevant code we now own: a signing
bug is a broken upload or, in the worst case, a URL that grants more than intended.

It is pinned against hard-coded vectors from the published AWS material (never fetched at test time):

| Vector                                                          | What it pins                                                  |
| --------------------------------------------------------------- | ------------------------------------------------------------- |
| `get-vanilla` from the AWS SigV4 test suite                     | canonical request, string to sign, signature, `Authorization` |
| S3 docs "GET Object" (`Range`, single-chunk payload)            | header signing with a non-`x-amz-` signed header              |
| S3 docs "PUT Object" (`/test$file.text`, `x-amz-storage-class`) | RFC 3986 encoding of `$` in the canonical URI                 |
| S3 docs query-string authentication (`X-Amz-Expires=86400`)     | presigning with `UNSIGNED-PAYLOAD`                            |

The presigned `PUT` signs `content-type` **and** `content-length`, so a browser that sends a
different type, or a body of any other length, is refused by the endpoint before a byte is stored.
`src/drivers/s3.test.ts` pins the exact presigned URL and signature for a fixed key, size, date and
credential, and re-derives the canonical request from first principles with `node:crypto` (no import
of `sigv4.ts`), so neither a change to the driver nor one to the signer can alter what a presigned
PUT authorises without a test failing.

## Errors

The package raises `AppError` from `@veilcommerce/shared` with no new error codes (design §7.5).
`details.storage` carries the reason: `invalid_options`, `driver_not_allowed` (403),
`not_configured` (503), `invalid_key` (400), `object_not_found` (404), `object_too_large` (413),
`upstream_failed` (503). `isStorageError(error, reason?)` narrows.

Neither a message nor `details` ever carries an object key, a presigned URL or a sink token.

## Tests

- `src/keys.test.ts`, `src/signatures.test.ts`, `src/sink-token.test.ts`, `src/sigv4.test.ts`,
  `src/stream.test.ts`, `src/create-storage.test.ts` - no I/O.
- `src/drivers/memory.test.ts`, `src/drivers/fs.test.ts` - the sink round trip, with the `fs` driver
  writing and reading real bytes in a temp directory.
- `src/drivers/s3.test.ts` - the `s3` driver against a stub `fetch` (signing, status mapping,
  configuration refusals) plus the pinned presigned URL, canonical request and signature.
- `src/s3.integration.test.ts` - live MinIO: presign-and-PUT, `head`, `read`, `delete`, a wrong
  content type, an expired URL, and the byte ceiling at the edge in both directions. **Skipped, not
  failed**, unless `STORAGE_TEST_S3_ENDPOINT` is set:

  ```bash
  # dev-only credentials, 127.0.0.1 only; also creates the private bucket
  docker compose -f infra/docker-compose.yml --profile storage up -d
  STORAGE_TEST_S3_ENDPOINT=http://127.0.0.1:9000 \
  STORAGE_TEST_S3_BUCKET=<bucket> STORAGE_TEST_S3_REGION=us-east-1 \
  STORAGE_TEST_S3_ACCESS_KEY_ID=<dev> STORAGE_TEST_S3_SECRET_ACCESS_KEY=<dev> \
    pnpm --filter @veilcommerce/storage test
  ```

  Credentials come from the environment only; this repository is public, so never hard-code one.
  `STORAGE_TEST_S3_BUCKET` defaults to `veilcommerce-test` and the test creates that bucket itself
  with a signed `PUT`, so the compose profile's `minio-setup` job is a convenience, not a
  prerequisite.

## Not in M2

Signed download URLs and any method that returns an address for an object (M4, beside the entitlement
check). Malware scanning, an orphan-object sweep for deleted stores and expired `pending` rows,
object-storage backup and per-merchant storage quotas (M6). Multipart upload: a 50 MiB ceiling does
not need it.
