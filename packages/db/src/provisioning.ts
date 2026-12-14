/**
 * Idempotent provisioning of the two LOGIN roles a deployment connects with (M1 design section 3.4,
 * THREAT_MODEL T1, RUNBOOK section 10.2):
 *
 *   veilcommerce_api     LOGIN NOINHERIT, granted veilcommerce_app      -> the HTTP API's DATABASE_URL
 *   veilcommerce_worker  LOGIN NOINHERIT, granted veilcommerce_service  -> worker / issuer DATABASE_URL
 *
 * Both are NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION and own nothing, so the
 * only privileges they ever hold are the ones `SET LOCAL ROLE` hands them inside a scope helper
 * (NOINHERIT: nothing is inherited implicitly). `assertRestrictedLogin()` verifies exactly these
 * properties at process start.
 *
 * Passwords are passed to Postgres as bind parameters into `set_config()` and quoted server-side
 * with `format('%L')` inside a DO block; nothing is ever string-interpolated into SQL. They are
 * additionally restricted to `[A-Za-z0-9_-]{24,}` so the resulting URLs need no percent-encoding.
 * The function is a library so the integration test can run it against the throw-away database with
 * throw-away role names; `scripts/provision-login-roles.ts` is the CLI.
 */
import postgres from 'postgres';

import { APP_ROLE, SERVICE_ROLE } from './client.js';

export const LOGIN_ROLE_PASSWORD_PATTERN = /^[A-Za-z0-9_-]{24,}$/;
const ROLE_NAME_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

export const API_LOGIN_ROLE = 'veilcommerce_api' as const;
export const WORKER_LOGIN_ROLE = 'veilcommerce_worker' as const;

export interface ProvisionLoginRolesOptions {
  apiPassword: string;
  workerPassword: string;
  /** Override the login role names (tests use throw-away names). */
  apiRole?: string | undefined;
  workerRole?: string | undefined;
}

export interface ProvisionedLogin {
  role: string;
  grantedRole: string;
  /** Connection URL for this login with the password replaced by `***`. */
  redactedUrl: string;
}

export interface ProvisionLoginRolesResult {
  api: ProvisionedLogin;
  worker: ProvisionedLogin;
  /** Whether `GRANT USAGE ON SCHEMA drizzle` was applied (the schema exists once migrations ran). */
  drizzleSchemaGranted: boolean;
}

export function validateLoginRolePassword(name: string, value: string | undefined): string {
  if (value === undefined || !LOGIN_ROLE_PASSWORD_PATTERN.test(value)) {
    throw new Error(
      `${name} must be set and be at least 24 characters of [A-Za-z0-9_-] (so it can be embedded in a URL verbatim)`,
    );
  }
  return value;
}

function assertRoleName(value: string): string {
  if (!ROLE_NAME_PATTERN.test(value)) {
    throw new Error(`invalid Postgres role name: ${JSON.stringify(value)}`);
  }
  return value;
}

/** `adminUrl` with the user replaced and the password redacted. */
export function loginUrl(adminUrl: string, role: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = role;
  url.password = password;
  return url.toString();
}

// Role name, password and granted role arrive through set_config() bind parameters; format() does
// the quoting. CREATE is guarded for idempotency; ALTER (re)applies the attributes and the password.
const UPSERT_LOGIN_ROLE = `
DO $$
DECLARE
  v_role     text := current_setting('veil.login_role');
  v_password text := current_setting('veil.login_password');
  v_granted  text := current_setting('veil.granted_role');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
    EXECUTE format('CREATE ROLE %I', v_role);
  END IF;
  EXECUTE format(
    'ALTER ROLE %I WITH LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L',
    v_role, v_password);
  EXECUTE format('GRANT %I TO %I', v_granted, v_role);
END
$$`;

const GRANT_DRIZZLE_SCHEMA = `
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA drizzle TO %I', current_setting('veil.granted_role'));
  END IF;
END
$$`;

/**
 * Create or update both login roles on the cluster behind `adminUrl` (the OWNER / direct URL, the
 * one `pnpm db:migrate` uses). Safe to re-run: existing roles get their attributes, grant and
 * password re-applied. Never prints or returns a password.
 */
export async function provisionLoginRoles(
  adminUrl: string,
  options: ProvisionLoginRolesOptions,
): Promise<ProvisionLoginRolesResult> {
  const apiRole = assertRoleName(options.apiRole ?? API_LOGIN_ROLE);
  const workerRole = assertRoleName(options.workerRole ?? WORKER_LOGIN_ROLE);
  const apiPassword = validateLoginRolePassword('VEIL_API_DB_PASSWORD', options.apiPassword);
  const workerPassword = validateLoginRolePassword(
    'VEIL_WORKER_DB_PASSWORD',
    options.workerPassword,
  );

  const sql = postgres(adminUrl, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const upsert = (role: string, password: string, granted: string) =>
      sql.begin(async (tx) => {
        await tx`SELECT set_config('veil.login_role', ${role}, true),
                        set_config('veil.login_password', ${password}, true),
                        set_config('veil.granted_role', ${granted}, true)`;
        await tx.unsafe(UPSERT_LOGIN_ROLE);
      });
    await upsert(apiRole, apiPassword, APP_ROLE);
    await upsert(workerRole, workerPassword, SERVICE_ROLE);

    const drizzleSchemaGranted = await sql.begin(async (tx) => {
      const [row] = await tx<{ exists: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle') AS exists`;
      await tx`SELECT set_config('veil.granted_role', ${APP_ROLE}, true)`;
      await tx.unsafe(GRANT_DRIZZLE_SCHEMA);
      return row?.exists === true;
    });

    return {
      api: {
        role: apiRole,
        grantedRole: APP_ROLE,
        redactedUrl: loginUrl(adminUrl, apiRole, '***'),
      },
      worker: {
        role: workerRole,
        grantedRole: SERVICE_ROLE,
        redactedUrl: loginUrl(adminUrl, workerRole, '***'),
      },
      drizzleSchemaGranted,
    };
  } finally {
    await sql.end({ timeout: 5 });
  }
}
