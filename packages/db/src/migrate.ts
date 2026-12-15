/**
 * CLI: `pnpm db:migrate` (root) / `pnpm --filter @veilcommerce/db migrate`.
 * Applies pending migrations from packages/db/drizzle/ to DATABASE_URL and exits non-zero on error.
 */
import { createDb } from './client.js';
import { describeDatabaseUrl, loadDatabaseUrl } from './env.js';
import { MIGRATION_MIN_POOL, runMigrations } from './migrator.js';

async function main(): Promise<void> {
  const url = loadDatabaseUrl();
  console.error(`[db:migrate] target ${describeDatabaseUrl(url)}`);
  // MIGRATION_MIN_POOL, not 1: `runMigrations` reserves one connection for the advisory lock and
  // drizzle needs a second to apply the batch, so a single-connection pool deadlocks.
  const handle = createDb(url, { max: MIGRATION_MIN_POOL });
  try {
    const result = await runMigrations(handle);
    console.error(`[db:migrate] ok - ${result.applied} migration(s) recorded`);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error('[db:migrate] FAILED', error instanceof Error ? error.message : error);
  process.exit(1);
});
