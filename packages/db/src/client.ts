/**
 * Database client factory and tenant scoping helpers.
 *
 * - `createDb(url)`                        : postgres.js pool + Drizzle with the full schema.
 * - `withStoreScope(db, storeId, fn)`      : transaction that assumes the RLS-restricted app role
 *                                            and sets `app.current_store_id` for that transaction.
 * - `withUserScope(db, userId, fn)`        : app role + `app.current_user_id`: the verified user's
 *                                            own row, their organisations/memberships and their
 *                                            organisations' stores (dashboard, onboarding).
 * - `withPublicScope(db, fn)`              : app role with no scope at all: sees only PUBLISHED
 *                                            stores (storefront slug resolution), nothing else.
 * - `withServiceScope(db, fn)`             : transaction under the documented RLS-bypassing
 *                                            service role. Cross-tenant by design; use sparingly.
 *
 * `storeId` / `userId` passed to the scope helpers MUST come from the server-derived request
 * context (verified Supabase identity -> users.id -> membership -> store, or a published store
 * resolved by host/slug on the server). Never from a client-supplied body, query string or header.
 *
 * SECURITY CAVEAT - `SET LOCAL ROLE` is not a privilege boundary. The scope helpers switch role
 * inside a transaction opened as the `DATABASE_URL` login user. Any SQL that runs inside that
 * transaction (e.g. an injected `RESET ROLE` / `SET ROLE veilcommerce_service`) returns to the login
 * user's own privileges. Two consequences for deployments (see drizzle/0001_rls_tenant_roles.sql):
 *   1. The API must connect as a dedicated LOGIN user that is NOT a superuser and does NOT own the
 *      tables, with only `veilcommerce_app` granted (`veilcommerce_api`, created by
 *      `scripts/provision-login-roles.ts`). The worker/webhook/reconciliation processes use a
 *      separate login user granted `veilcommerce_service` (`veilcommerce_worker`). The dev/CI
 *      superuser in .env.example bypasses RLS entirely, so RLS only "works" there because the tests
 *      assume the app role explicitly.
 *   2. RLS is defence in depth. Repository methods must still filter by the server-derived tenant id
 *      and must never interpolate untrusted SQL; parameterised queries only.
 * `assertRestrictedLogin(handle, { appEnv })` enforces (1) at process start: outside APP_ENV=local a
 * superuser / BYPASSRLS / table-owning login is refused (docs/THREAT_MODEL.md T1), and so is one
 * that merely INHERITs table ownership or is a member of (can `SET ROLE` to) a superuser/BYPASSRLS
 * role; locally it warns.
 */
import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import postgres, { type Sql } from 'postgres';

import * as schema from './schema/index.js';

export type Schema = typeof schema;
export type Db = PostgresJsDatabase<Schema> & { $client: Sql };
export type Tx = PgTransaction<
  PostgresJsQueryResultHKT,
  Schema,
  ExtractTablesWithRelations<Schema>
>;

/** Postgres role subject to the tenant RLS policies. Created by drizzle/0001_rls_tenant_roles.sql. */
export const APP_ROLE = 'veilcommerce_app' as const;
/**
 * Postgres role with BYPASSRLS. Anything running under it can read and write every tenant's rows.
 * Only platform code paths that are cross-tenant by definition may use it (webhook ingress, outbox
 * worker, reconciliation, seeding). Never hand a service-scoped transaction to request handlers.
 */
export const SERVICE_ROLE = 'veilcommerce_service' as const;

/** Session setting consulted by every store-scoped RLS policy (drizzle/0001). */
export const STORE_SCOPE_SETTING = 'app.current_store_id' as const;
/** Session setting consulted by the identity / organisation policies (drizzle/0002). */
export const USER_SCOPE_SETTING = 'app.current_user_id' as const;

const ROLE_NAME_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CreateDbOptions {
  /** Pool size. Keep small: Postgres connections are expensive and each scope holds one. */
  max?: number;
  /** Role assumed by `withStoreScope`. Set to `null` to skip SET ROLE (tests of the owner path). */
  appRole?: string | null;
  /** Role assumed by `withServiceScope`. Set to `null` to skip SET ROLE. */
  serviceRole?: string | null;
}

export interface DbHandle {
  db: Db;
  /** Closes the pool. Call on process shutdown (and in test teardown). */
  close(): Promise<void>;
  readonly options: Required<CreateDbOptions>;
}

export function createDb(url: string, options: CreateDbOptions = {}): DbHandle {
  const resolved: Required<CreateDbOptions> = {
    max: options.max ?? 5,
    appRole: options.appRole === undefined ? APP_ROLE : options.appRole,
    serviceRole: options.serviceRole === undefined ? SERVICE_ROLE : options.serviceRole,
  };
  for (const role of [resolved.appRole, resolved.serviceRole]) {
    if (role !== null && !ROLE_NAME_PATTERN.test(role)) {
      throw new Error(`invalid Postgres role name: ${JSON.stringify(role)}`);
    }
  }
  const client = postgres(url, {
    max: resolved.max,
    // Server-side prepared statements are incompatible with transaction-mode poolers (pgbouncer).
    prepare: false,
    onnotice: () => {},
  });
  const db = drizzle({ client, schema }) as Db;
  return {
    db,
    options: resolved,
    close: () => client.end({ timeout: 5 }),
  };
}

export interface StoreScope {
  /** Transaction already bound to the tenant; run every query through it. */
  tx: Tx;
  /** The tenant id the transaction is pinned to. */
  storeId: string;
}

export interface UserScope {
  /** Transaction bound to one verified user (app.current_user_id); run every query through it. */
  tx: Tx;
  /** `users.id` of the verified caller. Never a client-supplied value. */
  userId: string;
}

export interface PublicScope {
  /** App-role transaction with no tenant or user scope: only published stores are visible. */
  tx: Tx;
  /** Marker so a PublicScope can never be passed where a tenant or user scope is required. */
  readonly public: true;
}

export interface ServiceScope {
  tx: Tx;
  /** Marker so a ServiceScope can never be passed where a StoreScope is required. */
  readonly bypassesRls: true;
}

function assertUuid(value: string, helper: string, what: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new Error(`${helper}: ${what} must be a UUID from the server-side request context`);
  }
}

async function assumeAppRole(handle: DbHandle, tx: Tx): Promise<void> {
  if (handle.options.appRole !== null) {
    await tx.execute(sql`SET LOCAL ROLE ${sql.identifier(handle.options.appRole)}`);
  }
}

/**
 * Run `fn` in a transaction that is restricted to one store:
 *   SET LOCAL ROLE <appRole>; SELECT set_config('app.current_store_id', $storeId, true);
 * Both settings are transaction-local, so pooled connections are clean afterwards.
 *
 * @param storeId Tenant id derived on the server from the verified identity. Never from the client.
 */
export async function withStoreScope<T>(
  handle: DbHandle,
  storeId: string,
  fn: (scope: StoreScope) => Promise<T>,
): Promise<T> {
  assertUuid(storeId, 'withStoreScope', 'storeId');
  return handle.db.transaction(async (tx) => {
    await assumeAppRole(handle, tx);
    await tx.execute(sql`SELECT set_config(${STORE_SCOPE_SETTING}, ${storeId}, true)`);
    return fn({ tx, storeId });
  });
}

/**
 * Run `fn` in a transaction restricted to one verified user:
 *   SET LOCAL ROLE <appRole>; SELECT set_config('app.current_user_id', $userId, true);
 * The identity policies (drizzle/0002) then expose the user's own row, the organisations and
 * memberships they belong to, and their organisations' stores (plus every published store, which
 * is public anyway). Nothing store-scoped (products, orders, ...) is visible: open a
 * `withStoreScope` for that once the membership check has picked a store.
 *
 * @param userId `users.id` derived on the server from the verified Supabase identity. Never from the client.
 */
export async function withUserScope<T>(
  handle: DbHandle,
  userId: string,
  fn: (scope: UserScope) => Promise<T>,
): Promise<T> {
  assertUuid(userId, 'withUserScope', 'userId');
  return handle.db.transaction(async (tx) => {
    await assumeAppRole(handle, tx);
    await tx.execute(sql`SELECT set_config(${USER_SCOPE_SETTING}, ${userId}, true)`);
    return fn({ tx, userId });
  });
}

/**
 * Run `fn` as the app role with NO scope: the unauthenticated public path. The only rows RLS
 * exposes are published stores (`stores_published_public_read`), which is what the storefront
 * needs to turn a slug into a `storeId` before opening a `withStoreScope` for the catalogue.
 */
export async function withPublicScope<T>(
  handle: DbHandle,
  fn: (scope: PublicScope) => Promise<T>,
): Promise<T> {
  return handle.db.transaction(async (tx) => {
    await assumeAppRole(handle, tx);
    return fn({ tx, public: true });
  });
}

/** Minimal pino-compatible logger surface (`logger.warn(obj, msg)`); a Fastify/pino logger satisfies it. */
export interface RestrictedLoginLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
}

export interface AssertRestrictedLoginOptions {
  /** `APP_ENV`: `local` warns, anything else (`sandbox`, `production`) throws. */
  appEnv: string;
  /** Receives the warning in local mode. Optional so CLI tools can call this without a logger. */
  logger?: RestrictedLoginLogger | undefined;
  /**
   * Superuser / BYPASSRLS roles this login is ALLOWED to be a member of. Empty by default (the API
   * login may only hold `veilcommerce_app`). The worker / issuer, whose job is to `SET ROLE
   * veilcommerce_service`, passes `[SERVICE_ROLE]`; nothing that handles client input ever should.
   */
  allowMembershipOf?: readonly string[] | undefined;
}

export interface RestrictedLoginReport {
  /** `current_user` of the connection. */
  user: string;
  superuser: boolean;
  bypassRls: boolean;
  /**
   * Tables in schema `public` whose owner's privileges the login holds, directly or through an
   * INHERIT membership (`pg_has_role(current_user, tableowner, 'USAGE')`). An owner bypasses RLS.
   */
  ownedTables: string[];
  /** True when at least one of `ownedTables` is owned by another role the login inherits from. */
  inheritedOwner: boolean;
  /**
   * Superuser or BYPASSRLS roles (other than the login itself) the login is a member of, i.e. could
   * reach with `SET ROLE` (`pg_has_role(current_user, role, 'MEMBER')`), minus `allowMembershipOf`.
   */
  privilegedMemberships: string[];
  /** True when nothing above is set: the login only has what `SET ROLE veilcommerce_app` hands it. */
  restricted: boolean;
}

export const UNRESTRICTED_LOGIN_MESSAGE =
  'DATABASE_URL login must not be superuser, BYPASSRLS or table owner outside APP_ENV=local';

/**
 * Verify that the `DATABASE_URL` login cannot bypass RLS on its own (THREAT_MODEL T1). Checks, for
 * `current_user`:
 *   - `pg_roles.rolsuper` / `rolbypassrls`;
 *   - tables in schema `public` whose owner it is or whose owner it INHERITs from
 *     (`pg_has_role(current_user, tableowner, 'USAGE')`) - an INHERIT member of the migrating role
 *     owns the tables for RLS purposes without `tableowner = current_user` ever being true;
 *   - membership of any other superuser / BYPASSRLS role (`pg_has_role(..., 'MEMBER')`): a NOINHERIT
 *     login granted `veilcommerce_service` passes the two checks above yet can `SET ROLE` out of RLS,
 *     so it is refused unless the caller lists that role in `allowMembershipOf` (worker / issuer).
 * Outside `APP_ENV=local` any hit throws `UNRESTRICTED_LOGIN_MESSAGE` followed by the reasons; locally
 * (dev superuser from .env.example) it logs one warning. Call once at startup, before readiness goes
 * green. Runs as the login itself - deliberately no scope helper.
 */
export async function assertRestrictedLogin(
  handle: DbHandle,
  options: AssertRestrictedLoginOptions,
): Promise<RestrictedLoginReport> {
  const allowed = new Set(options.allowMembershipOf ?? []);
  const [role] = await handle.db.execute<{
    rolname: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
  }>(sql`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`);
  if (!role) throw new Error('assertRestrictedLogin: current_user not found in pg_roles');
  const owned = await handle.db.execute<{ tablename: string; tableowner: string }>(
    sql`SELECT tablename, tableowner FROM pg_tables
        WHERE schemaname = 'public' AND pg_has_role(current_user, tableowner, 'USAGE')
        ORDER BY 1`,
  );
  const memberships = await handle.db.execute<{ rolname: string }>(
    sql`SELECT r.rolname FROM pg_roles r
        WHERE (r.rolsuper OR r.rolbypassrls)
          AND r.rolname <> current_user
          AND pg_has_role(current_user, r.oid, 'MEMBER')
        ORDER BY 1`,
  );
  const report: RestrictedLoginReport = {
    user: role.rolname,
    superuser: role.rolsuper,
    bypassRls: role.rolbypassrls,
    ownedTables: owned.map((row) => row.tablename),
    inheritedOwner: owned.some((row) => row.tableowner !== role.rolname),
    privilegedMemberships: memberships
      .map((row) => row.rolname)
      .filter((name) => !allowed.has(name)),
    restricted: false,
  };
  report.restricted =
    !report.superuser &&
    !report.bypassRls &&
    report.ownedTables.length === 0 &&
    report.privilegedMemberships.length === 0;
  if (report.restricted) return report;

  const reasons: string[] = [];
  if (report.superuser) reasons.push('superuser');
  if (report.bypassRls) reasons.push('BYPASSRLS');
  if (report.ownedTables.length > 0) {
    reasons.push(
      `${report.inheritedOwner ? 'inherits ownership of' : 'owns'} ${report.ownedTables.length} table(s) in public`,
    );
  }
  for (const name of report.privilegedMemberships) {
    reasons.push(`member of superuser/BYPASSRLS role ${JSON.stringify(name)}`);
  }
  if (options.appEnv !== 'local') {
    throw new Error(`${UNRESTRICTED_LOGIN_MESSAGE} (${report.user}: ${reasons.join('; ')})`);
  }
  options.logger?.warn(
    {
      user: report.user,
      superuser: report.superuser,
      bypassRls: report.bypassRls,
      ownedTables: report.ownedTables.length,
      inheritedOwner: report.inheritedOwner,
      privilegedMemberships: report.privilegedMemberships,
      appEnv: options.appEnv,
    },
    'DATABASE_URL login bypasses RLS (superuser / BYPASSRLS / table owner / privileged membership); tolerated only because APP_ENV=local',
  );
  return report;
}

/**
 * Run `fn` in a transaction under the RLS-bypassing service role.
 *
 * WARNING: cross-tenant. Allowed only for platform-level work (webhook ingress before the tenant
 * is known, outbox worker, reconciliation, seed/admin tooling). Every call site must be reviewed
 * and must scope its own queries by `store_id` explicitly where a tenant is known.
 */
export async function withServiceScope<T>(
  handle: DbHandle,
  fn: (scope: ServiceScope) => Promise<T>,
): Promise<T> {
  return handle.db.transaction(async (tx) => {
    if (handle.options.serviceRole !== null) {
      await tx.execute(sql`SET LOCAL ROLE ${sql.identifier(handle.options.serviceRole)}`);
    }
    return fn({ tx, bypassesRls: true });
  });
}
