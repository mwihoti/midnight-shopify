/**
 * CLI: `pnpm db:provision-roles` (root alias) or `pnpm --filter @veilcommerce/db provision-roles`.
 * Creates or updates the two LOGIN roles a deployment connects with (see src/provisioning.ts):
 *
 *   veilcommerce_api     granted veilcommerce_app      <- VEIL_API_DB_PASSWORD
 *   veilcommerce_worker  granted veilcommerce_service  <- VEIL_WORKER_DB_PASSWORD
 *
 * Connects with DATABASE_URL, which MUST be the owner / direct URL (the one migrations use), never a
 * pooled or restricted one. Prints the resulting connection URLs with the password replaced by
 * `***`; the real URLs are DATABASE_URL with the user and password swapped in, which you assemble
 * where the secret is stored (Vercel project env, worker host). Idempotent: re-running re-applies
 * attributes, grants and passwords (password rotation = change the env var and run again).
 */
import { describeDatabaseUrl, loadDatabaseUrl } from '../src/env.js';
import { provisionLoginRoles, validateLoginRolePassword } from '../src/provisioning.js';

async function main(): Promise<void> {
  const adminUrl = loadDatabaseUrl(); // also loads the repo-root .env
  const apiPassword = validateLoginRolePassword(
    'VEIL_API_DB_PASSWORD',
    process.env.VEIL_API_DB_PASSWORD,
  );
  const workerPassword = validateLoginRolePassword(
    'VEIL_WORKER_DB_PASSWORD',
    process.env.VEIL_WORKER_DB_PASSWORD,
  );

  console.error(`[db:provision-roles] cluster ${describeDatabaseUrl(adminUrl)}`);
  const result = await provisionLoginRoles(adminUrl, { apiPassword, workerPassword });

  console.error(`[db:provision-roles] ok`);
  console.error(`  ${result.api.role} (GRANT ${result.api.grantedRole})`);
  console.error(`    DATABASE_URL for the API:    ${result.api.redactedUrl}`);
  console.error(`  ${result.worker.role} (GRANT ${result.worker.grantedRole})`);
  console.error(`    DATABASE_URL for the worker: ${result.worker.redactedUrl}`);
  console.error(
    result.drizzleSchemaGranted
      ? `  GRANT USAGE ON SCHEMA drizzle TO ${result.api.grantedRole}: applied`
      : `  schema drizzle does not exist yet (run pnpm db:migrate first); USAGE grant skipped`,
  );
  console.error(
    '  Replace *** with the matching VEIL_*_DB_PASSWORD where the secret is stored; never paste real URLs in chat or commits.',
  );
}

main().catch((error: unknown) => {
  console.error('[db:provision-roles] FAILED', error instanceof Error ? error.message : error);
  process.exit(1);
});
