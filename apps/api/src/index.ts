/**
 * Process entrypoint (standalone mode): load .env (local dev only), validate configuration, start
 * the server on API_BIND_HOST:API_PORT (default 127.0.0.1:4000) and shut down gracefully on
 * SIGINT/SIGTERM. On Vercel the same `buildServer` is hosted by apps/web instead (ADR-0010).
 */
import { resolve } from 'node:path';

import { loadApiEnv, redactApiEnv } from '@veilcommerce/config';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

import { buildServer } from './server.js';

// Repo-root .env for local development; real deployments inject variables directly.
loadDotenv({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

const SHUTDOWN_GRACE_MS = 10_000;

/** Hosts that keep the API on this machine only (the default). */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

/**
 * Listen settings are a concern of this entrypoint only (the Vercel bridge binds nothing), so they
 * are not part of `ApiEnv`. Same defaults and rules as the full server schema.
 */
const listenEnvSchema = z.object({
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_BIND_HOST: z.string().trim().min(1).default('127.0.0.1'),
});

async function main(): Promise<void> {
  // Throws EnvValidationError (every problem listed) or ProductionMoneyGuardError before anything
  // opens a socket.
  const env = loadApiEnv();
  const listen = listenEnvSchema.parse(process.env);

  // Owns the database pool and the readiness probes; `assertRestrictedLogin` runs inside.
  const app = await buildServer({
    env,
    prettyLogs: env.NODE_ENV !== 'production' && process.stdout.isTTY,
  });

  app.log.info({ env: redactApiEnv(env) }, 'effective configuration (secrets redacted)');

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down: draining in-flight requests');
    const forceExit = setTimeout(() => {
      app.log.error('graceful shutdown timed out; exiting');
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    forceExit.unref();
    app
      .close()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        app.log.error({ err: error }, 'error during shutdown');
        process.exit(1);
      });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  // Loopback by default (API_BIND_HOST=127.0.0.1): a developer machine never exposes the API on the
  // LAN or Docker bridge interfaces. Deployments opt in to 0.0.0.0 / a private interface explicitly.
  if (!LOOPBACK_HOSTS.has(listen.API_BIND_HOST.toLowerCase())) {
    app.log.warn(
      { host: listen.API_BIND_HOST },
      'API_BIND_HOST is not loopback; the API is reachable from other hosts on that interface',
    );
  }
  await app.listen({ port: listen.API_PORT, host: listen.API_BIND_HOST });
}

main().catch((error: unknown) => {
  // Configuration errors are printed verbatim: they contain variable names, never secret values.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
