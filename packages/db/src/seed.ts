/**
 * CLI: `pnpm db:seed` (root) / `pnpm --filter @veilcommerce/db seed`.
 * Inserts DEMO/SEED DATA (see seeding.ts). Idempotent - safe to run repeatedly. Refuses to run
 * when APP_ENV=production so demo rows can never land in a real database.
 */
import { createDb } from './client.js';
import { describeDatabaseUrl, loadDatabaseUrl } from './env.js';
import { runSeed, SEED_LABEL } from './seeding.js';

async function main(): Promise<void> {
  const url = loadDatabaseUrl();
  if (process.env.APP_ENV === 'production') {
    throw new Error('refusing to seed DEMO/SEED DATA into a production environment');
  }
  console.error(`[db:seed] ${SEED_LABEL} -> ${describeDatabaseUrl(url)}`);
  const handle = createDb(url, { max: 1 });
  try {
    const summary = await runSeed(handle);
    console.error('[db:seed] ok', summary);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error('[db:seed] FAILED', error instanceof Error ? error.message : error);
  process.exit(1);
});
