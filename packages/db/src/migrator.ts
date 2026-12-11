/**
 * Programmatic migration runner shared by `src/migrate.ts` (CLI) and the integration tests.
 * Applies every SQL file in packages/db/drizzle/ in journal order using drizzle-orm's migrator,
 * recording progress in `drizzle.__drizzle_migrations`.
 */
import { resolve } from 'node:path';

import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import type { DbHandle } from './client.js';

export const MIGRATIONS_FOLDER = resolve(import.meta.dirname, '../drizzle');

export interface MigrationResult {
  /** Number of migration rows recorded after the run. */
  applied: number;
}

export async function runMigrations(handle: DbHandle): Promise<MigrationResult> {
  await migrate(handle.db, { migrationsFolder: MIGRATIONS_FOLDER });
  const rows = await handle.db.execute<{ count: string }>(
    sql`SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations`,
  );
  return { applied: Number(rows[0]?.count ?? 0) };
}
