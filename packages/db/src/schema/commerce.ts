/**
 * Commerce tables (plan section 4): payment_accounts, orders, order_items, payment_attempts,
 * webhook_events.
 *
 * Money rules (plan section 4): fiat in integer minor units (bigint), crypto amounts as exact
 * `numeric(38,18)` strings - never floating point. Currency, asset, network and expiry are stored
 * explicitly on each payment attempt so settlement checks (plan section 6, step 4) never guess.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { products } from './catalog.js';
import {
  CURRENCY_CHECK_PATTERN,
  createdAt,
  timestamptz,
  updatedAt,
  uuidPrimaryKey,
} from './columns.js';
import {
  orderStatusEnum,
  paymentAccountStatusEnum,
  paymentProviderEnum,
  paymentStatusEnum,
  refundStatusEnum,
} from './enums.js';
import { stores } from './stores.js';

export const paymentAccounts = pgTable(
  'payment_accounts',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'cascade' }),
    provider: paymentProviderEnum('provider').notNull(),
    /** Merchant-owned account identifier at the provider (settlement goes to the merchant). */
    externalAccountRef: text('external_account_ref').notNull(),
    status: paymentAccountStatusEnum('status').notNull().default('pending'),
    /**
     * Opaque reference into encrypted secret storage (KMS/vault path). The provider API key or
     * webhook secret itself is NEVER stored in this table (plan sections 9 and 11).
     */
    secretRef: text('secret_ref'),
    /**
     * Provider-specific, NON-SECRET settlement configuration the merchant edits in the dashboard,
     * e.g. Hushh: `{ recipient: "alice.night", nightPerUnit: "2.5" }` (recipient name / handle /
     * email, NIGHT-per-1.00-of-store-currency rate as a decimal string). Anything secret stays a
     * reference in `secret_ref`; never API keys, seeds or passport keys here
     * (`drizzle/0004_hushh_provider.sql`).
     */
    settlementConfig: jsonb('settlement_config').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('payment_accounts_provider_external_ref_unique').on(t.provider, t.externalAccountRef),
    unique('payment_accounts_id_store_id_unique').on(t.id, t.storeId),
    index('payment_accounts_store_id_provider_idx').on(t.storeId, t.provider),
    /**
     * At most one ACTIVE account per (store, provider) (M3 design): a merchant must disable the
     * old account before activating a new one for the same provider, so checkout's provider
     * resolution is never ambiguous. `pending`/`disabled` rows are unconstrained - only `active`
     * is exclusive. Enforced here rather than only in the repository because the repository's
     * check-then-insert has a race window; the index is the actual guarantee.
     */
    uniqueIndex('payment_accounts_store_id_provider_active_unique')
      .on(t.storeId, t.provider)
      .where(sql`${t.status} = 'active'`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    /** PII: buyer e-mail, encrypted at the application layer (ciphertext + key id, M3). */
    customerEmailEncrypted: text('customer_email_encrypted').notNull(),
    /** Keyed blind index (HMAC) of the lower-cased e-mail for "find my orders" lookups. */
    customerEmailHash: text('customer_email_hash').notNull(),
    totalMinor: bigint('total_minor', { mode: 'bigint' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    status: orderStatusEnum('status').notNull().default('pending_payment'),
    /** Refund lifecycle is tracked separately from delivery (plan section 6). */
    refundStatus: refundStatusEnum('refund_status').notNull().default('none'),
    /** Client-supplied idempotency key, unique per store (plan section 6, step 2). */
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    expiresAt: timestamptz('expires_at').notNull(),
    paidAt: timestamptz('paid_at'),
    fulfilledAt: timestamptz('fulfilled_at'),
  },
  (t) => [
    unique('orders_store_id_idempotency_key_unique').on(t.storeId, t.idempotencyKey),
    unique('orders_id_store_id_unique').on(t.id, t.storeId),
    index('orders_store_id_status_idx').on(t.storeId, t.status),
    index('orders_store_id_created_at_idx').on(t.storeId, t.createdAt),
    index('orders_store_id_customer_email_hash_idx').on(t.storeId, t.customerEmailHash),
    index('orders_status_expires_at_idx').on(t.status, t.expiresAt),
    check('orders_total_minor_nonnegative_check', sql`${t.totalMinor} >= 0`),
    check('orders_currency_iso4217_check', sql`${t.currency} ~ ${CURRENCY_CHECK_PATTERN}`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuidPrimaryKey(),
    orderId: uuid('order_id').notNull(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    productId: uuid('product_id').notNull(),
    /** Asset version sold; the download handler resolves it against product_assets. */
    assetVersion: integer('asset_version').notNull(),
    quantity: integer('quantity').notNull().default(1),
    // Immutable snapshot of what was sold (plan section 6, step 2).
    titleSnapshot: text('title_snapshot').notNull(),
    unitPriceMinorSnapshot: bigint('unit_price_minor_snapshot', { mode: 'bigint' }).notNull(),
    currencySnapshot: char('currency_snapshot', { length: 3 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'order_items_order_store_fk',
      columns: [t.orderId, t.storeId],
      foreignColumns: [orders.id, orders.storeId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'order_items_product_store_fk',
      columns: [t.productId, t.storeId],
      foreignColumns: [products.id, products.storeId],
    }).onDelete('restrict'),
    unique('order_items_id_store_id_unique').on(t.id, t.storeId),
    index('order_items_store_id_order_id_idx').on(t.storeId, t.orderId),
    index('order_items_store_id_product_id_idx').on(t.storeId, t.productId),
    check('order_items_quantity_positive_check', sql`${t.quantity} > 0`),
    check('order_items_asset_version_positive_check', sql`${t.assetVersion} > 0`),
    check('order_items_unit_price_nonnegative_check', sql`${t.unitPriceMinorSnapshot} >= 0`),
    check(
      'order_items_currency_iso4217_check',
      sql`${t.currencySnapshot} ~ ${CURRENCY_CHECK_PATTERN}`,
    ),
  ],
);

export const paymentAttempts = pgTable(
  'payment_attempts',
  {
    id: uuidPrimaryKey(),
    orderId: uuid('order_id').notNull(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    /** Null only for the labelled `fake` simulation adapter, which has no merchant account. */
    paymentAccountId: uuid('payment_account_id'),
    provider: paymentProviderEnum('provider').notNull(),
    /** Provider's invoice/charge id - the durable handle for webhooks and reconciliation. */
    providerInvoiceId: text('provider_invoice_id').notNull(),
    /** Exact decimal in the asset's natural unit (e.g. "5.000000" USDC). Never a float. */
    expectedAmount: numeric('expected_amount', { precision: 38, scale: 18 }).notNull(),
    /** Set from the authoritative provider state on settlement; compared, never trusted blindly. */
    settledAmount: numeric('settled_amount', { precision: 38, scale: 18 }),
    /** Asset symbol such as USDC or BTC. */
    asset: text('asset').notNull(),
    /** Network/chain identifier such as base-sepolia or lightning; never left implicit. */
    network: text('network').notNull(),
    status: paymentStatusEnum('status').notNull().default('created'),
    /** Idempotency key passed to the adapter's createInvoice. */
    idempotencyKey: text('idempotency_key').notNull(),
    /** Provider-hosted checkout URL or null when instructions are displayed inline. */
    checkoutUrl: text('checkout_url'),
    /**
     * `Invoice.providerData` from the adapter (`@veilcommerce/payments`): provider-specific,
     * sensitive-but-not-secret material needed to reproduce / reconcile / recover the attempt,
     * e.g. Hushh `rhoHex` + commitment so the merchant can claim a tip their inbox scan missed.
     * Never raw provider payloads, API keys or anything that lets a third party move funds; never
     * logged; never returned from public endpoints (`drizzle/0004_hushh_provider.sql`).
     */
    providerData: jsonb('provider_data').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    expiresAt: timestamptz('expires_at').notNull(),
    settledAt: timestamptz('settled_at'),
  },
  (t) => [
    foreignKey({
      name: 'payment_attempts_order_store_fk',
      columns: [t.orderId, t.storeId],
      foreignColumns: [orders.id, orders.storeId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'payment_attempts_account_store_fk',
      columns: [t.paymentAccountId, t.storeId],
      foreignColumns: [paymentAccounts.id, paymentAccounts.storeId],
    }).onDelete('restrict'),
    unique('payment_attempts_provider_invoice_unique').on(t.provider, t.providerInvoiceId),
    unique('payment_attempts_store_id_idempotency_key_unique').on(t.storeId, t.idempotencyKey),
    index('payment_attempts_store_id_order_id_idx').on(t.storeId, t.orderId),
    index('payment_attempts_status_expires_at_idx').on(t.status, t.expiresAt),
    check('payment_attempts_expected_amount_positive_check', sql`${t.expectedAmount} > 0`),
    /**
     * Hushh attempts live on Midnight TEST networks only (plan section 7: mainnet is out of scope).
     * `provider::text` instead of the enum literal: migrations run inside one transaction and
     * Postgres refuses to use an enum value added in that same transaction (SQLSTATE 55P04).
     * ILIKE so the match is case-insensitive like `isMainnetNetworkId()` in packages/config.
     */
    check(
      'payment_attempts_hushh_no_mainnet_check',
      sql`${t.provider}::text <> 'hushh' OR ${t.network} NOT ILIKE '%mainnet%'`,
    ),
    /**
     * The M3 USDC sandbox providers (ADR-0007) are sandbox-only in the MVP; no mainnet funds
     * before provider onboarding, legal review and security gates (plan section 1). Same shape as
     * the Hushh check above, added by `drizzle/0007_request_network_provider.sql`.
     */
    check(
      'payment_attempts_request_network_no_mainnet_check',
      sql`${t.provider}::text <> 'request-network' OR ${t.network} NOT ILIKE '%mainnet%'`,
    ),
    check(
      'payment_attempts_onchain_watcher_no_mainnet_check',
      sql`${t.provider}::text <> 'onchain-watcher' OR ${t.network} NOT ILIKE '%mainnet%'`,
    ),
  ],
);

export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: uuidPrimaryKey(),
    provider: paymentProviderEnum('provider').notNull(),
    /** Provider account scope the signature was verified against (plan section 6, step 3). */
    accountRef: text('account_ref').notNull(),
    /** Provider's durable event id - stored BEFORE acknowledging the webhook. */
    eventId: text('event_id').notNull(),
    /** Resolved from account_ref after verification; null until/unless resolvable. */
    storeId: uuid('store_id').references(() => stores.id, { onDelete: 'set null' }),
    eventType: text('event_type').notNull(),
    /** Lower-case hex SHA-256 of the raw body. The raw payload itself is not persisted here. */
    payloadDigest: text('payload_digest').notNull(),
    receivedAt: timestamptz('received_at').notNull().defaultNow(),
    processedAt: timestamptz('processed_at'),
    processingError: text('processing_error'),
  },
  (t) => [
    unique('webhook_events_provider_account_event_unique').on(t.provider, t.accountRef, t.eventId),
    index('webhook_events_store_id_received_at_idx').on(t.storeId, t.receivedAt),
    index('webhook_events_unprocessed_idx')
      .on(t.receivedAt)
      .where(sql`${t.processedAt} IS NULL`),
    check('webhook_events_payload_digest_sha256_check', sql`${t.payloadDigest} ~ '^[0-9a-f]{64}$'`),
  ],
);
