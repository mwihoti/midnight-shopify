# @veilcommerce/config

Shared TypeScript base config (`tsconfig.base.json`) and the zod-validated environment schema
(`src/env.ts`). Import `loadApiEnv()` in the HTTP API (`apps/api`, also hosted as a Vercel function
by `apps/web`; needs only `APP_BASE_URL` and `DATABASE_URL`, `REDIS_URL` optional,
`SESSION_TTL_HOURS` 1..720), `loadServerEnv()` in the worker/issuer entry points (the full set) and
`loadPublicEnv()` in the web app (`NEXT_PUBLIC_API_BASE_URL` optional: absent means the same-origin
`/api` path). All three throw an aggregated, readable error at startup. Any Midnight network id
containing `mainnet` is refused **unconditionally** (plan §7: mainnet is out of scope for the MVP;
no flag enables it). Live payment providers are refused unless `APP_ENV=production` and
`ALLOW_PRODUCTION_PAYMENTS=true`. `TRUST_PROXY` (`false` | `true` | IP/CIDR list) is parsed here
for the API's Fastify `trustProxy` setting.

## Private asset storage (ADR-0012, M2 design §4)

Merchant files are reached through the `@veilcommerce/storage` port, and this package decides which
driver it gets. The whole group lives in **both** `serverEnvSchema` and `apiEnvSchema` with
identical parsers, because the API issues upload intents, verifies bytes at `complete` and hosts the
dev-only sink route.

| Variable                | Schema                                     | Default                |
| ----------------------- | ------------------------------------------ | ---------------------- |
| `STORAGE_DRIVER`        | `memory` \| `fs` \| `s3`                   | `fs`                   |
| `STORAGE_FS_ROOT`       | non-empty string; empty means default      | `.veilcommerce/assets` |
| `STORAGE_SINK_SECRET`   | optional, min 32 chars — **[server-only]** | unset                  |
| `MAX_ASSET_BYTES`       | integer `1..52428800`                      | `52428800` (50 MiB)    |
| `MAX_SINK_UPLOAD_BYTES` | integer `1..1048576`                       | `1048576` (1 MiB)      |
| `R2_ENDPOINT`           | http(s) URL, optional — **[server-only]**  | unset                  |
| `R2_BUCKET`             | optional string — **[server-only]**        | unset                  |
| `R2_ACCESS_KEY_ID`      | optional string — **[server-only]**        | unset                  |
| `R2_SECRET_ACCESS_KEY`  | optional string — **[server-only]**        | unset                  |
| `R2_REGION`             | non-empty string; empty means default      | `auto`                 |

### Driver matrix

| Driver   | Upload target                                 | Durable | Allowed when                       | Needs                       |
| -------- | --------------------------------------------- | ------- | ---------------------------------- | --------------------------- |
| `memory` | in-process sink (`PUT /v1/uploads/:token`)    | no      | `APP_ENV=local` or `NODE_ENV=test` | `STORAGE_SINK_SECRET`       |
| `fs`     | same sink, bytes under `STORAGE_FS_ROOT`      | no      | `APP_ENV=local` or `NODE_ENV=test` | `STORAGE_SINK_SECRET`       |
| `s3`     | presigned R2 `PUT`, straight from the browser | yes     | anywhere                           | all four `R2_*` credentials |

`STORAGE_DRIVER` defaults to `fs`, so a fresh clone has working uploads with no cloud account; the
effective upload ceiling through the sink is `MAX_SINK_UPLOAD_BYTES`, not `MAX_ASSET_BYTES`, because
Next's body limit, the ADR-0010 `inject()` bridge and Fastify's `bodyLimit` all sit in the way.

Two refusals, deliberately in different places:

- **Missing `s3` credentials** are a `superRefine` on the schema, so `STORAGE_DRIVER=s3` with any of
  `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` or `R2_SECRET_ACCESS_KEY` unset fails at startup
  with the variable named. An empty string counts as unset, so `R2_BUCKET=` is refused too. The
  shape of each value is still validated when the driver is `fs` or `memory`, so switching driver
  later cannot surface a new failure.
- **A non-durable driver outside `APP_ENV=local` / `NODE_ENV=test`** is refused by
  `assertDurableStorage()`, which `createStorage()` in `@veilcommerce/storage` calls — **not** by
  `loadServerEnv()` / `loadApiEnv()`. Since `STORAGE_DRIVER` defaults to `fs`, a loader-level refusal
  would stop a sandbox deployment from booting at all, while M2 design §2.4 requires only the asset
  routes to answer `503` with the rest of the API working. `nonDurableStorageViolations()` is the
  pure, testable form.

`STORAGE_SINK_SECRET` is in both `SERVER_ONLY_KEYS` and `API_SERVER_ONLY_KEYS`, as are the four
`R2_*` credentials, so neither `redactServerEnv()` nor `redactApiEnv()` can print them.

Local MinIO instead of R2: `docker compose -f infra/docker-compose.yml --profile storage up -d`
(optional, loopback-only, dev-only credentials; the server creates its own bucket and keeps it
private — there is no separate `mc` job, because that image is no longer anonymously pullable).
See `docs/RUNBOOK.md` §12.
