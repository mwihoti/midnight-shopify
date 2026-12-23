/**
 * Fulfilment tables (plan section 4): entitlements, download_tokens, privacy_credentials.
 *
 * Privacy rules: `privacy_credentials` stores only an opaque commitment and chain references -
 * never the holder's secret. `download_tokens` stores only a hash of the bearer token.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { createdAt, timestamptz, updatedAt, uuidPrimaryKey } from './columns.js';
import { orderItems } from './commerce.js';
import {
  credentialChallengeStatusEnum,
  credentialStatusEnum,
  entitlementStateEnum,
} from './enums.js';
import { stores } from './stores.js';

export const entitlements = pgTable(
  'entitlements',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    orderItemId: uuid('order_item_id').notNull(),
    /**
     * 1..quantity. One entitlement per purchased unit; the unique constraint below is what makes
     * duplicate settlement webhooks unable to mint extra entitlements (plan section 6, step 5).
     */
    sequenceNo: integer('sequence_no').notNull().default(1),
    /** Opaque owner binding (e.g. HMAC of the verified buyer identity). Not the e-mail itself. */
    ownerBinding: text('owner_binding').notNull(),
    state: entitlementStateEnum('state').notNull().default('active'),
    createdAt: createdAt(),
    revokedAt: timestamptz('revoked_at'),
    /** Operator-facing reason, e.g. "refund confirmed" - never a payload copy. */
    revokedReason: text('revoked_reason'),
  },
  (t) => [
    foreignKey({
      name: 'entitlements_order_item_store_fk',
      columns: [t.orderItemId, t.storeId],
      foreignColumns: [orderItems.id, orderItems.storeId],
    }).onDelete('restrict'),
    unique('entitlements_order_item_id_sequence_no_unique').on(t.orderItemId, t.sequenceNo),
    unique('entitlements_id_store_id_unique').on(t.id, t.storeId),
    index('entitlements_store_id_owner_binding_idx').on(t.storeId, t.ownerBinding),
    index('entitlements_store_id_state_idx').on(t.storeId, t.state),
    check('entitlements_sequence_no_positive_check', sql`${t.sequenceNo} > 0`),
    check(
      'entitlements_revoked_consistency_check',
      sql`(${t.state} = 'revoked') = (${t.revokedAt} IS NOT NULL)`,
    ),
  ],
);

export const downloadTokens = pgTable(
  'download_tokens',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    entitlementId: uuid('entitlement_id').notNull(),
    /** SHA-256 (hex) of the bearer token. The token itself is only ever sent to the buyer. */
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    useCount: integer('use_count').notNull().default(0),
    maxUses: integer('max_uses').notNull().default(1),
    createdAt: createdAt(),
    lastUsedAt: timestamptz('last_used_at'),
  },
  (t) => [
    foreignKey({
      name: 'download_tokens_entitlement_store_fk',
      columns: [t.entitlementId, t.storeId],
      foreignColumns: [entitlements.id, entitlements.storeId],
    }).onDelete('cascade'),
    unique('download_tokens_token_hash_unique').on(t.tokenHash),
    index('download_tokens_store_id_entitlement_id_idx').on(t.storeId, t.entitlementId),
    index('download_tokens_expires_at_idx').on(t.expiresAt),
    check('download_tokens_use_count_nonnegative_check', sql`${t.useCount} >= 0`),
    check('download_tokens_max_uses_positive_check', sql`${t.maxUses} > 0`),
    check('download_tokens_use_count_within_max_check', sql`${t.useCount} <= ${t.maxUses}`),
    check('download_tokens_token_hash_sha256_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const privacyCredentials = pgTable(
  'privacy_credentials',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    entitlementId: uuid('entitlement_id').notNull(),
    /**
     * Opaque commitment published on Midnight (plan section 7). The holder secret that opens it
     * lives only in the buyer's wallet / private state - it is NEVER stored by the platform.
     */
    commitment: text('commitment'),
    /**
     * Holder binding (M5 design §1 deviation): the ed25519 public key the buyer's device derived from
     * its holder secret. Only the public half is stored; later holder-signed requests check against it.
     */
    holderPublicKey: text('holder_public_key'),
    /** Deployed purchase-entitlement contract address (test networks only in MVP). */
    contractAddress: text('contract_address'),
    /** Midnight network id the credential lives on, e.g. undeployed/preprod. Never mainnet. */
    networkId: text('network_id'),
    status: credentialStatusEnum('status').notNull().default('unclaimed'),
    issueTxRef: text('issue_tx_ref'),
    revokeTxRef: text('revoke_tx_ref'),
    /** Issuance retries (issue_failed -> issuing) are counted for alerting (plan section 9). */
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    issuedAt: timestamptz('issued_at'),
    revokedAt: timestamptz('revoked_at'),
  },
  (t) => [
    foreignKey({
      name: 'privacy_credentials_entitlement_store_fk',
      columns: [t.entitlementId, t.storeId],
      foreignColumns: [entitlements.id, entitlements.storeId],
    }).onDelete('restrict'),
    unique('privacy_credentials_entitlement_id_unique').on(t.entitlementId),
    unique('privacy_credentials_id_store_id_unique').on(t.id, t.storeId),
    unique('privacy_credentials_commitment_unique').on(t.contractAddress, t.commitment),
    index('privacy_credentials_store_id_status_idx').on(t.storeId, t.status),
    check('privacy_credentials_attempts_nonnegative_check', sql`${t.attempts} >= 0`),
    check(
      'privacy_credentials_holder_public_key_hex_check',
      sql`${t.holderPublicKey} IS NULL OR ${t.holderPublicKey} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'privacy_credentials_no_mainnet_check',
      sql`${t.networkId} IS NULL OR ${t.networkId} NOT LIKE '%mainnet%'`,
    ),
  ],
);

/**
 * A verifier-issued challenge for one active credential (plan section 7 "claim/prove/revoke"). The
 * challenge is random and public; `proof_record` is `proofRecord(challenge, scope, entitlementId)`
 * from the contract, the value `proveEntitlement` writes to the public `fulfilled` set. Verification
 * is that membership check through the indexer, never a trust in the buyer's client.
 */
export const credentialChallenges = pgTable(
  'credential_challenges',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    entitlementId: uuid('entitlement_id').notNull(),
    credentialId: uuid('credential_id').notNull(),
    challenge: text('challenge').notNull(),
    epoch: bigint('epoch', { mode: 'number' }).notNull().default(1),
    deadline: timestamptz('deadline').notNull(),
    proofRecord: text('proof_record').notNull(),
    status: credentialChallengeStatusEnum('status').notNull().default('issued'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    verifiedAt: timestamptz('verified_at'),
  },
  (t) => [
    foreignKey({
      name: 'credential_challenges_credential_store_fk',
      columns: [t.credentialId, t.storeId],
      foreignColumns: [privacyCredentials.id, privacyCredentials.storeId],
    }).onDelete('restrict'),
    unique('credential_challenges_challenge_unique').on(t.challenge),
    index('credential_challenges_credential_id_status_idx').on(t.credentialId, t.status),
    check('credential_challenges_challenge_hex_check', sql`${t.challenge} ~ '^[0-9a-f]{64}$'`),
    check('credential_challenges_proof_record_hex_check', sql`${t.proofRecord} ~ '^[0-9a-f]{64}$'`),
    check('credential_challenges_epoch_positive_check', sql`${t.epoch} > 0`),
  ],
);

/**
 * Server-issued one-time nonces the holder must sign over when claiming a credential
 * (THREAT_MODEL T11): without one, every signed input (`entitlementId`, `commitment`) is chosen by
 * the caller, so a captured claim request could be replayed elsewhere. A challenge binds the
 * signature to this server, this entitlement and this moment; `consumed_at` makes it single-use
 * (guarded `WHERE consumed_at IS NULL`, so two racing claims cannot both spend it).
 *
 * Deliberately NOT `credential_challenges`: that table is the verifier flow and requires an
 * existing credential row (`credential_id` NOT NULL), while a claim challenge exists BEFORE any
 * credential does. No FK to privacy_credentials, no proof_record, no status enum.
 */
export const credentialClaimChallenges = pgTable(
  'credential_claim_challenges',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    entitlementId: uuid('entitlement_id').notNull(),
    challenge: text('challenge').notNull(),
    deadline: timestamptz('deadline').notNull(),
    consumedAt: timestamptz('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'credential_claim_challenges_entitlement_store_fk',
      columns: [t.entitlementId, t.storeId],
      foreignColumns: [entitlements.id, entitlements.storeId],
    }).onDelete('restrict'),
    unique('credential_claim_challenges_challenge_unique').on(t.challenge),
    index('credential_claim_challenges_entitlement_id_idx').on(t.entitlementId),
    check(
      'credential_claim_challenges_challenge_hex_check',
      sql`${t.challenge} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);
