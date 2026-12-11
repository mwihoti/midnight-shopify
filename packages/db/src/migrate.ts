/**
 * CLI: `pnpm db:migrate` (root) / `pnpm --filter @veilcommerce/db migrate`.
 * Applies pending migrations from packages/db/drizzle/ to DATABASE_URL and exits non-zero on error.
 */
import { createDb } from './client.js';
import { describeDatabaseUrl, loadDatabaseUrl } from './env.js';
import { runMigrations } from './migrator.js';

async function main(): Promise<void> {
  const url = loadDatabaseUrl();
  console.error(`[db:migrate] target ${describeDatabaseUrl(url)}`);
  const handle = createDb(url, { max: 1 });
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
