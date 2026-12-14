/**
 * The one Fastify API instance per process (M1 design §1, ADR-0010).
 *
 * Both the public bridge (`app/api/[[...path]]/route.ts`) and the in-process caller used by server
 * components and actions (`lib/api/server.ts`) share this module-level cached `buildServer()`
 * promise, so a Vercel function instance opens one Postgres pool (max 3) no matter how it is
 * reached. The env is the real `loadApiEnv` over `process.env` (plus the Vercel-derived values
 * from `lib/api/env.ts`); there are no placeholders and no stubbed readiness probes.
 *
 * A failed build is logged once (redacted: the message never contains env values; URL
 * credentials are masked) and the cache is cleared so the next request retries instead of
 * serving a dead promise for the life of the instance.
 *
 * Server-only: importing this from a client component would try to bundle Fastify and Postgres.
 */
import { buildServer, type ApiServer } from '@veilcommerce/api/server';
import { loadApiEnv } from '@veilcommerce/config';

import { redactErrorMessage } from './bridge';
import { apiEnvSource } from './env';

export type { ApiServer };

let cached: Promise<ApiServer> | undefined;

async function build(): Promise<ApiServer> {
  const env = loadApiEnv(
    apiEnvSource(process.env, {
      // Literal expression on purpose: Next inlines it at build time (see lib/api/env.ts).
      inlinedPublicAppBaseUrl: process.env.NEXT_PUBLIC_APP_BASE_URL,
    }),
  );
  const app = await buildServer({ env, prettyLogs: false });
  await app.ready();
  return app;
}

/** The ready API instance; rejects when it cannot be built (callers answer 503). */
export function getApi(): Promise<ApiServer> {
  if (cached === undefined) {
    const building = build();
    cached = building;
    building.catch((error: unknown) => {
      console.error(
        `[api] buildServer failed; the next request retries: ${redactErrorMessage(error)}`,
      );
      if (cached === building) cached = undefined;
    });
  }
  return cached;
}

/** Test hook: forget the cached instance (does not close it). */
export function resetApiInstance(): void {
  cached = undefined;
}
