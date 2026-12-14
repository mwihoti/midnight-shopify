/**
 * @veilcommerce/db - Drizzle schema, migrations, seed and tenant-aware repositories
 * (plan section 4). See README.md in this package for the RLS model and the service-role warning.
 */
export * as schema from './schema/index.js';
export * from './schema/index.js';
export {
  APP_ROLE,
  SERVICE_ROLE,
  STORE_SCOPE_SETTING,
  UNRESTRICTED_LOGIN_MESSAGE,
  USER_SCOPE_SETTING,
  assertRestrictedLogin,
  createDb,
  withPublicScope,
  withServiceScope,
  withStoreScope,
  withUserScope,
} from './client.js';
export type {
  AssertRestrictedLoginOptions,
  CreateDbOptions,
  Db,
  DbHandle,
  PublicScope,
  RestrictedLoginLogger,
  RestrictedLoginReport,
  Schema,
  ServiceScope,
  StoreScope,
  Tx,
  UserScope,
} from './client.js';
export { MIGRATIONS_FOLDER, runMigrations } from './migrator.js';
export type { MigrationResult } from './migrator.js';
export { SEED, SEED_LABEL, SEED_UUIDS, runSeed } from './seeding.js';
export type { SeedSummary } from './seeding.js';
export {
  API_LOGIN_ROLE,
  LOGIN_ROLE_PASSWORD_PATTERN,
  WORKER_LOGIN_ROLE,
  provisionLoginRoles,
  validateLoginRolePassword,
} from './provisioning.js';
export type {
  ProvisionLoginRolesOptions,
  ProvisionLoginRolesResult,
  ProvisionedLogin,
} from './provisioning.js';
export {
  ALLOWED_STORE_TRANSITIONS,
  canChangeSlug,
  canTransitionStore,
  storesRepository,
} from './repositories/stores.js';
export type {
  NewStoreInput,
  PublicStoreRow,
  StorePatch,
  StoreRow,
  StoreStatus,
  StoreWithRole,
} from './repositories/stores.js';
export { productsRepository } from './repositories/products.js';
export type { NewProductInput, ProductRow, ProductStatus } from './repositories/products.js';
export { accountsRepository } from './repositories/accounts.js';
export type {
  AccountUser,
  LoginLookup,
  RegisterAccountInput,
  RegisteredAccount,
} from './repositories/accounts.js';
export { SESSION_USER_AGENT_MAX_LENGTH, sessionsRepository } from './repositories/sessions.js';
export type { CreateSessionInput } from './repositories/sessions.js';
export { isManagerRole, organizationsRepository } from './repositories/organizations.js';
export type {
  ManagerRole,
  MembershipRole,
  OrganizationForUser,
} from './repositories/organizations.js';
export { pgConstraintName, pgErrorCode } from './repositories/pg-errors.js';

/** Table names from plan section 4 (+ M1 account tables), exported so other packages can reference them consistently. */
export const TABLE_NAMES = [
  'users',
  'organizations',
  'memberships',
  'user_credentials',
  'sessions',
  'stores',
  'products',
  'product_assets',
  'payment_accounts',
  'orders',
  'order_items',
  'payment_attempts',
  'webhook_events',
  'entitlements',
  'download_tokens',
  'privacy_credentials',
  'outbox_jobs',
  'audit_events',
] as const;
export type TableName = (typeof TABLE_NAMES)[number];

/**
 * Identity / organisation / account tables. Not store-scoped; protected by the
 * `app.current_user_id` policies in drizzle/0002 (own row, own organisations and their rosters)
 * and drizzle/0005 (own credentials and sessions).
 */
export const IDENTITY_TABLES = [
  'users',
  'organizations',
  'memberships',
  'user_credentials',
  'sessions',
] as const satisfies ReadonlyArray<TableName>;

/** Tables that carry `store_id` and are protected by the tenant RLS policies. */
export const TENANT_TABLES = [
  'stores',
  'products',
  'product_assets',
  'payment_accounts',
  'orders',
  'order_items',
  'payment_attempts',
  'webhook_events',
  'entitlements',
  'download_tokens',
  'privacy_credentials',
  'outbox_jobs',
  'audit_events',
] as const satisfies ReadonlyArray<TableName>;

/** Every table with row-level security enabled (all eighteen: sixteen since drizzle/0002, two more in 0005). */
export const RLS_TABLES = [...IDENTITY_TABLES, ...TENANT_TABLES] as const;
