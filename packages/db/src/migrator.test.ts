import { describe, expect, it } from 'vitest';

import type { DbHandle } from './client.js';
import {
  isConcurrentCatalogueUpdate,
  MIGRATION_ADVISORY_LOCK_KEY,
  MIGRATION_MIN_POOL,
  runMigrations,
} from './migrator.js';

/**
 * Error shape postgres.js raises, wrapped the way drizzle wraps it: the SQLSTATE sits on a `cause`
 * some levels down from the error the caller actually catches.
 */
function wrapped(code: string, message: string, depth = 2): Error {
  let error: Error & { code?: string } = Object.assign(new Error(message), { code });
  for (let i = 0; i < depth; i += 1) {
    error = Object.assign(new Error(`Failed query: -- some migration\n${message}`), {
      cause: error,
    });
  }
  return error;
}

describe('isConcurrentCatalogueUpdate', () => {
  it('retries the shared role-catalogue races of migration 0001', () => {
    // ALTER ROLE ... BYPASSRLS from two databases at once.
    expect(isConcurrentCatalogueUpdate(wrapped('XX000', 'tuple concurrently updated'))).toBe(true);
    // `IF NOT EXISTS ... CREATE ROLE` from two databases at once, on a cluster where the roles do
    // not exist yet. This is the CI-only failure: a developer machine created the roles long ago, so
    // the check short-circuits and the race never fires locally.
    expect(
      isConcurrentCatalogueUpdate(
        wrapped(
          '23505',
          'duplicate key value violates unique constraint "pg_authid_rolname_index"',
        ),
      ),
    ).toBe(true);
  });

  it('retries ordinary serialisation noise whatever the message says', () => {
    for (const code of ['40001', '40P01', '55P03']) {
      expect(isConcurrentCatalogueUpdate(wrapped(code, 'anything at all')), code).toBe(true);
    }
  });

  it('does NOT retry a genuine unique violation in a data migration', () => {
    // The whole point of narrowing 23505: a real duplicate must fail loudly on the first attempt
    // rather than be retried eight times and then reported as a concurrency problem.
    for (const constraint of [
      'stores_slug_unique',
      'products_store_id_slug_unique',
      'product_assets_object_key_unique',
      'memberships_org_id_user_id_unique',
    ]) {
      expect(
        isConcurrentCatalogueUpdate(
          wrapped('23505', `duplicate key value violates unique constraint "${constraint}"`),
        ),
        constraint,
      ).toBe(false);
    }
  });

  it('does NOT retry an unrelated internal error', () => {
    // XX000 is `internal_error` and covers a great deal more than the catalogue race.
    expect(isConcurrentCatalogueUpdate(wrapped('XX000', 'something else entirely'))).toBe(false);
  });

  it('does not retry ordinary failures, including ones carrying no SQLSTATE', () => {
    expect(isConcurrentCatalogueUpdate(wrapped('42P01', 'relation "nope" does not exist'))).toBe(
      false,
    );
    expect(isConcurrentCatalogueUpdate(wrapped('23503', 'violates foreign key constraint'))).toBe(
      false,
    );
    expect(isConcurrentCatalogueUpdate(new Error('ECONNREFUSED'))).toBe(false);
    expect(isConcurrentCatalogueUpdate(undefined)).toBe(false);
    expect(isConcurrentCatalogueUpdate(null)).toBe(false);
    expect(isConcurrentCatalogueUpdate('a string')).toBe(false);
  });

  it('finds the SQLSTATE however deeply drizzle wrapped it, and stops digging eventually', () => {
    expect(isConcurrentCatalogueUpdate(wrapped('XX000', 'tuple concurrently updated', 6))).toBe(
      true,
    );
    // The walk is bounded, so a self-referential or absurdly deep chain cannot hang the migrator.
    expect(isConcurrentCatalogueUpdate(wrapped('XX000', 'tuple concurrently updated', 40))).toBe(
      false,
    );
  });

  it('pins the minimum pool, so the deadlock cannot be reintroduced by lowering it', () => {
    expect(MIGRATION_MIN_POOL).toBe(2);
  });

  it('pins the advisory lock key, which must not drift between releases', () => {
    // Two processes agreeing on the mutex is the entire point; a changed key silently stops
    // serialising anything against an older deployment still holding the old one.
    expect(MIGRATION_ADVISORY_LOCK_KEY).toBe(7_265_696_108_109_111n);
  });
});

describe('runMigrations pool guard', () => {
  /**
   * Handle whose pool would deadlock. `db` is deliberately a throwing proxy: the guard must reject
   * before it touches the database at all, so any contact with it is itself the failure.
   */
  function handleWithPool(max: number): DbHandle {
    const unreachable = new Proxy(
      {},
      {
        get() {
          throw new Error('runMigrations touched the database despite an unusable pool');
        },
      },
    );
    return {
      db: unreachable,
      close: () => Promise.reject(new Error('close() should not be reached')),
      options: { max, appRole: 'veilcommerce_app', serviceRole: 'veilcommerce_service' },
    } as unknown as DbHandle;
  }

  it('refuses a single-connection pool instead of hanging on reserve()', async () => {
    // The M2 regression: `reserve()` takes the only connection, drizzle asks the same pool for
    // another, and the migration waits on a lock its own run is holding. Nothing is in flight, so no
    // statement or lock timeout can abort it; `pnpm db:migrate` hung until CI's 30-minute job
    // timeout. A refusal that names the cause is the difference between a one-line fix and an
    // afternoon.
    await expect(runMigrations(handleWithPool(1))).rejects.toThrow(
      /needs a pool of at least 2 connections \(got 1\)/,
    );
  });

  it('refuses an empty pool too', async () => {
    await expect(runMigrations(handleWithPool(0))).rejects.toThrow(
      /at least 2 connections \(got 0\)/,
    );
  });

  it('lets a pool of exactly the minimum through to the database', async () => {
    // Not a deadlock: it must get far enough to try, and the throwing proxy is what proves it did.
    await expect(runMigrations(handleWithPool(MIGRATION_MIN_POOL))).rejects.toThrow(
      /touched the database/,
    );
  });
});
