/**
 * Programmatic migration runner shared by `src/migrate.ts` (CLI) and the integration tests.
 * Applies every SQL file in packages/db/drizzle/ in journal order using drizzle-orm's migrator,
 * recording progress in `drizzle.__drizzle_migrations`.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import type { DbHandle } from './client.js';

// Derived from `import.meta.url` rather than `import.meta.dirname`: bundlers (Turbopack, when this
// package is inlined into a Next.js route handler) define only `url` on `import.meta`. Not written
// as `new URL('../drizzle', import.meta.url)` because Turbopack treats that as an asset reference.
export const MIGRATIONS_FOLDER = resolve(dirname(fileURLToPath(import.meta.url)), '../drizzle');

export interface MigrationResult {
  /** Number of migration rows recorded after the run. */
  applied: number;
}

/**
 * Advisory-lock key serialising migration runs against ONE database, so two processes pointed at the
 * same database (two Vercel instances, a CLI run racing a test) cannot interleave.
 *
 * It does NOT serialise across databases: PostgreSQL puts the database OID in the advisory lock tag,
 * so `pg_advisory_lock(k)` from database A and from database B are different locks. Verified
 * empirically on Postgres 17 - two handles on different databases both acquire the same key at once.
 * The cross-database collision is handled by {@link isConcurrentCatalogueUpdate} below instead.
 *
 * The value is arbitrary but must never change: `veilcommerce.migrate` as a fixed 64-bit key.
 */
export const MIGRATION_ADVISORY_LOCK_KEY = 7_265_696_108_109_111n;

/** How long to wait for another process's migration on the same database before giving up (ms). */
const MIGRATION_LOCK_TIMEOUT_MS = 120_000;

/** Attempts for the cross-database catalogue race; the first attempt is not a retry. */
const MIGRATION_ATTEMPTS = 8;

/**
 * Migration 0001 touches `pg_authid`, which is shared by the whole CLUSTER while the advisory lock
 * above only covers one database. Two DIFFERENT databases migrating at the same time therefore race
 * on the role catalogue in two distinct ways, and neither is reachable by any lock a non-superuser
 * can take:
 *
 * - `ALTER ROLE veilcommerce_service BYPASSRLS` updates the same catalogue row from both, and the
 *   loser fails with SQLSTATE XX000 "tuple concurrently updated".
 * - `IF NOT EXISTS (SELECT 1 FROM pg_roles ...) THEN CREATE ROLE` is a check-then-act: on a cluster
 *   where the roles do not exist yet, every database passes the check and all but one fail with
 *   SQLSTATE 23505 on `pg_authid_rolname_index`.
 *
 * The second one is invisible on a developer machine, because the dev database created the roles
 * long ago and the `IF NOT EXISTS` short-circuits; it fires only against a cold cluster, which is
 * exactly what a CI Postgres service is. Reproduced at 3 failures out of 4 concurrent databases on a
 * fresh postgres:17, and 0 out of 4 once the roles exist.
 *
 * Migrations 0000-0006 are frozen, so the remedy for both is to retry: drizzle runs the whole batch
 * in one transaction, so a failed attempt leaves nothing behind and the retry finds the roles
 * already created by whichever database won.
 *
 * Also retries the ordinary concurrency codes a parallel test run can produce.
 */
export function isConcurrentCatalogueUpdate(error: unknown): boolean {
  // Retried whatever the message: ordinary serialisation, deadlock and lock-timeout noise.
  const serialisation = new Set(['40001', '40P01', '55P03']);
  for (
    let cause: unknown = error, depth = 0;
    cause !== null && cause !== undefined && depth < 8;
    depth += 1
  ) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === 'string') {
      const message = String((cause as { message?: unknown }).message ?? '');
      if (serialisation.has(code)) return true;
      // XX000 is `internal_error` and 23505 is a plain unique violation; both are far too broad to
      // retry wholesale, and a genuine duplicate in a data migration MUST still fail loudly. Each is
      // therefore narrowed to the one shared-catalogue race it stands for.
      if (code === 'XX000' && message.includes('tuple concurrently updated')) return true;
      if (code === '23505' && message.includes('pg_authid_rolname_index')) return true;
    }
    cause = (cause as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Smallest pool `runMigrations` can work in: the advisory lock sits on a reserved connection for the
 * whole run, and drizzle then needs a second one to apply the batch.
 */
export const MIGRATION_MIN_POOL = 2;

async function migrateOnce(handle: DbHandle): Promise<MigrationResult> {
  // The lock is held on a reserved connection for the whole run. It is a mutex, so it need not sit
  // on the same connection as the migration itself; it only has to outlive it.
  const reserved = await handle.db.$client.reserve();
  try {
    // `SET` takes no bind parameters, so the timeout goes through `set_config`, which does.
    await reserved`SELECT set_config('lock_timeout', ${String(MIGRATION_LOCK_TIMEOUT_MS)}, false)`;
    await reserved`SELECT pg_advisory_lock(${MIGRATION_ADVISORY_LOCK_KEY})`;
    try {
      await migrate(handle.db, { migrationsFolder: MIGRATIONS_FOLDER });
      const rows = await handle.db.execute<{ count: string }>(
        sql`SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations`,
      );
      return { applied: Number(rows[0]?.count ?? 0) };
    } finally {
      await reserved`SELECT pg_advisory_unlock(${MIGRATION_ADVISORY_LOCK_KEY})`;
    }
  } finally {
    reserved.release();
  }
}

export async function runMigrations(handle: DbHandle): Promise<MigrationResult> {
  // Refuse a pool that cannot hold both connections, instead of deadlocking on `reserve()`.
  // `reserve()` takes a connection out of the pool and drizzle then asks the same pool for another,
  // so in a `max: 1` pool the migration waits for a connection its own lock is holding — forever,
  // with no query in flight for any statement or lock timeout to abort. `pnpm db:migrate` shipped
  // exactly that in M2: it printed its target line and then hung until CI's 30-minute job timeout
  // killed it. A deadlock is indistinguishable from a slow migration, so it is worth a loud refusal.
  if (handle.options.max < MIGRATION_MIN_POOL) {
    throw new Error(
      `runMigrations needs a pool of at least ${MIGRATION_MIN_POOL} connections (got ${handle.options.max}): ` +
        'the advisory lock holds one for the whole run and drizzle needs another to apply the batch.',
    );
  }
  let lastError: unknown;
  for (let attempt = 1; attempt <= MIGRATION_ATTEMPTS; attempt += 1) {
    try {
      return await migrateOnce(handle);
    } catch (error) {
      if (!isConcurrentCatalogueUpdate(error) || attempt === MIGRATION_ATTEMPTS) throw error;
      lastError = error;
      // Exponential backoff with jitter, so a burst of parallel test workers spreads out instead of
      // colliding again in lock-step. Deterministic ceiling: 40+80+160+320+640+1280+2560 = ~5 s.
      const base = 40 * 2 ** (attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, base + Math.floor(Math.random() * base)));
    }
  }
  /* c8 ignore next */
  throw lastError;
}
