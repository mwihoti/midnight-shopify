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
  USER_SCOPE_SETTING,
  createDb,
  withPublicScope,
  withServiceScope,
  withStoreScope,
  withUserScope,
} from './client.js';
export type {
  CreateDbOptions,
  Db,
  DbHandle,
  PublicScope,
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
export { storesRepository } from './repositories/stores.js';
export type { StoreRow } from './repositories/stores.js';
export { productsRepository } from './repositories/products.js';
export type { NewProductInput, ProductRow, ProductStatus } from './repositories/products.js';

/** Table names from plan section 4, exported so other packages can reference them consistently. */
export const TABLE_NAMES = [
  'users',
  'organizations',
  'memberships',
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
 * Identity / organisation tables. Not store-scoped; protected by the `app.current_user_id`
 * policies in drizzle/0002 (own row, own organisations and their rosters).
 */
export const IDENTITY_TABLES = [
  'users',
  'organizations',
  'memberships',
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

/** Every table with row-level security enabled (all sixteen since drizzle/0002). */
export const RLS_TABLES = [...IDENTITY_TABLES, ...TENANT_TABLES] as const;
