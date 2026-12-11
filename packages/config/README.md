# @veilcommerce/config

Shared TypeScript base config (`tsconfig.base.json`) and the zod-validated environment schema
(`src/env.ts`). Import `loadServerEnv()` in API/worker/issuer entry points and `loadPublicEnv()`
in the web app. Both throw an aggregated, readable error at startup. Any Midnight network id
containing `mainnet` is refused **unconditionally** (plan §7: mainnet is out of scope for the MVP;
no flag enables it). Live payment providers are refused unless `APP_ENV=production` and
`ALLOW_PRODUCTION_PAYMENTS=true`. `TRUST_PROXY` (`false` | `true` | IP/CIDR list) is parsed here
for the API's Fastify `trustProxy` setting.
