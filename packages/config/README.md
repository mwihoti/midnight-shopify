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
