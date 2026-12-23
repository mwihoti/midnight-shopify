/**
 * @veilcommerce/db - Drizzle schema, migrations, seed and tenant-aware repositories
 * (plan section 4). See README.md in this package for the RLS model and the service-role warning.
 */
export * as schema from './schema/index.js';
export * from './schema/index.js';
export {
  APP_ROLE,
  PUBLIC_CATALOG_SCOPE_KIND,
  SCOPE_KIND_SETTING,
  SERVICE_ROLE,
  STORE_SCOPE_SETTING,
  TENANT_SCOPE_KIND,
  UNRESTRICTED_LOGIN_MESSAGE,
  USER_SCOPE_SETTING,
  assertRestrictedLogin,
  createDb,
  withPublicScope,
  withPublicStoreScope,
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
  PublicStoreScope,
  RestrictedLoginLogger,
  RestrictedLoginReport,
  Schema,
  ScopeKind,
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
export {
  ALLOWED_PRODUCT_TRANSITIONS,
  PRODUCT_PAGE_LIMIT_DEFAULT,
  PRODUCT_PAGE_LIMIT_MAX,
  canChangeProductSlug,
  canTransitionProduct,
  decodeProductCursor,
  encodeProductCursor,
  productCursorCondition,
  productsRepository,
} from './repositories/products.js';
export type {
  NewProductInput,
  ProductCursorPosition,
  ProductListFilter,
  ProductListPage,
  ProductPatch,
  ProductRow,
  ProductStatus,
} from './repositories/products.js';
export { MAX_ASSETS_PER_PRODUCT, productAssetsRepository } from './repositories/product-assets.js';
export type {
  AssetState,
  NewPendingAssetInput,
  ProductAssetRow,
  VerifiedAssetInput,
} from './repositories/product-assets.js';
export {
  PUBLIC_CATALOG_LIMIT_DEFAULT,
  PUBLIC_CATALOG_LIMIT_MAX,
  publicCatalogRepository,
} from './repositories/public-catalog.js';
// `PublicProductAssetRow` lives here, not in `product-assets.js`: the buyer-visible three-column
// projection is read through the SECURITY DEFINER function under `withPublicStoreScope`, and
// `productAssetsRepository` is merchant-facing only (M2_DESIGN section 5.2.1).
export type {
  PublicCatalogListOptions,
  PublicCatalogPage,
  PublicProductAssetRow,
  PublicProductDetailRow,
  PublicProductRow,
} from './repositories/public-catalog.js';
export { checkoutCatalogRepository } from './repositories/checkout-catalog.js';
export type { CheckoutProductRow } from './repositories/checkout-catalog.js';
export {
  ORDER_PAGE_LIMIT_DEFAULT,
  ORDER_PAGE_LIMIT_MAX,
  ordersRepository,
} from './repositories/orders.js';
export type {
  NewOrderInput,
  NewOrderLineInput,
  OrderItemRow,
  OrderListFilter,
  OrderListPage,
  OrderRow,
  OrderStatus,
} from './repositories/orders.js';
export { paymentAttemptsRepository } from './repositories/payment-attempts.js';
export type {
  NewPaymentAttemptInput,
  PaymentAttemptRow,
  PaymentState,
} from './repositories/payment-attempts.js';
export { entitlementsRepository } from './repositories/entitlements.js';
export type {
  EntitlementRow,
  NewEntitlementLineInput,
  SoldAssetRow,
} from './repositories/entitlements.js';
export {
  DOWNLOAD_TOKEN_MAX_USES_DEFAULT,
  DOWNLOAD_TOKEN_TTL_MS_DEFAULT,
  downloadTokensRepository,
} from './repositories/download-tokens.js';
export type {
  DownloadTokenRow,
  MintDownloadTokenInput,
  MintedDownloadToken,
} from './repositories/download-tokens.js';
export { privacyCredentialsRepository } from './repositories/privacy-credentials.js';
export {
  type CredentialChallengeRow,
  credentialChallengesRepository,
} from './repositories/credential-challenges.js';
export {
  type CredentialClaimChallengeRow,
  credentialClaimChallengesRepository,
} from './repositories/credential-claim-challenges.js';
export type {
  MarkActiveInput,
  MarkRevokedInput,
  PrivacyCredentialRow,
  PrivacyCredentialStatus,
} from './repositories/privacy-credentials.js';
export { outboxRepository } from './repositories/outbox.js';
export type {
  FetchDueOutboxJobsInput,
  NewOutboxJobInput,
  OutboxJobRow,
  OutboxJobStatus,
} from './repositories/outbox.js';
export { fulfillmentRepository } from './repositories/fulfillment.js';
export type { FulfillOrderResult } from './repositories/fulfillment.js';
export { paymentAccountsRepository } from './repositories/payment-accounts.js';
export type {
  NewPaymentAccountInput,
  PaymentAccountPatch,
  PaymentAccountRow,
  PaymentAccountStatus,
} from './repositories/payment-accounts.js';
export { webhookEventsRepository } from './repositories/webhook-events.js';
export type {
  InsertWebhookEventResult,
  NewWebhookEventInput,
  WebhookEventRow,
} from './repositories/webhook-events.js';
export { auditEventsRepository, statusTransitionVerb } from './repositories/audit-events.js';
export type {
  AuditActor,
  AuditActorType,
  AuditEventRow,
  RecordAuditEventInput,
  RecordStoreAuditEventInput,
} from './repositories/audit-events.js';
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
export {
  PG_CHECK_VIOLATION,
  PG_INSUFFICIENT_PRIVILEGE,
  PG_UNIQUE_VIOLATION,
  pgConstraintName,
  pgErrorCode,
} from './repositories/pg-errors.js';
export type { TranslatePgErrorOptions } from './repositories/pg-errors.js';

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
  'credential_challenges',
  'credential_claim_challenges',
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
  'credential_challenges',
  'credential_claim_challenges',
  'outbox_jobs',
  'audit_events',
] as const satisfies ReadonlyArray<TableName>;

/** Every table with row-level security enabled (all twenty: sixteen since drizzle/0002, two in 0005, credential_challenges in 0010, credential_claim_challenges in 0012). */
export const RLS_TABLES = [...IDENTITY_TABLES, ...TENANT_TABLES] as const;
