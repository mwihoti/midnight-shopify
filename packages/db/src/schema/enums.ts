/**
 * Postgres enums. The four state machines, the membership roles and the store statuses come
 * straight from `@veilcommerce/shared` (plan section 6; M1 request schemas) so the database, the
 * transition guards and the API validators can never disagree about the allowed values.
 */
import {
  CREDENTIAL_STATES,
  MEMBERSHIP_ROLES,
  ORDER_STATES,
  PAYMENT_PROVIDER_IDS,
  PAYMENT_STATES,
  REFUND_STATES,
  STORE_STATUSES,
} from '@veilcommerce/shared';
import { pgEnum } from 'drizzle-orm/pg-core';

export { MEMBERSHIP_ROLES, STORE_STATUSES };
/**
 * Product lifecycle (M2, docs/M2_DESIGN.md section 5.1). `@veilcommerce/shared` mirrors this array
 * as `PRODUCT_STATUSES` / `productStatusSchema`; keep the two lists identical so the database enum,
 * the transition guards and the API validators can never disagree.
 */
export const PRODUCT_STATUSES = ['draft', 'published', 'archived'] as const;
/**
 * Upload quarantine state of a `product_assets` row (M2, docs/M2_DESIGN.md section 3.3,
 * ADR-0012 decision 7). `pending` -> an intent was issued, no bytes are trusted; `verified` -> the
 * server read the stored object back, the size matched and the signature matched the declared
 * content type, and `content_hash` is the SHA-256 it computed; `quarantined` -> verification failed,
 * the object was deleted from storage and the row is kept for the audit trail. Only `verified`
 * permits publishing, and there is no transition out of `quarantined` in M2.
 *
 * This is byte verification, NOT malware scanning: a signature-correct PDF carrying a malicious
 * payload is `verified` (ADR-0012, M6 follow-up).
 *
 * `@veilcommerce/shared` mirrors this array as `PRODUCT_ASSET_STATES` / `productAssetStateSchema`
 * (the API validator); keep the two lists identical.
 */
export const ASSET_STATES = ['pending', 'verified', 'quarantined'] as const;
/**
 * `fake` is the visibly labelled SIMULATION adapter (M3); never enabled in production.
 * `hushh` is "Pay with Hushh - NIGHT on Midnight testnet" (`@veilcommerce/payments-hushh`,
 * `drizzle/0004_hushh_provider.sql`): test networks only, a CHECK on `payment_attempts` refuses a
 * `network` containing `mainnet` for this provider. `request-network` and `onchain-watcher` are
 * the M3 USDC sandbox adapters (ADR-0007, `drizzle/0007_request_network_provider.sql`); `coinbase`
 * is parked (ADR-0007 decision 4), declared but not implemented by `@veilcommerce/payments`.
 *
 * Imported from `@veilcommerce/shared` rather than declared here, unlike `PAYMENT_PROVIDERS` in
 * `@veilcommerce/config` (which has no workspace dependencies by design and keeps its own literal
 * copy instead; `packages/db/src/schema/enums.test.ts` pins the two equal).
 */
export const PAYMENT_PROVIDER_KINDS = PAYMENT_PROVIDER_IDS;
export const PAYMENT_ACCOUNT_STATUSES = ['pending', 'active', 'disabled'] as const;
export const ENTITLEMENT_STATES = ['active', 'revoked'] as const;
export const OUTBOX_STATUSES = ['pending', 'processing', 'succeeded', 'failed', 'dead'] as const;
export const AUDIT_ACTOR_TYPES = ['user', 'service', 'system'] as const;

export const membershipRoleEnum = pgEnum('membership_role', MEMBERSHIP_ROLES);
export const storeStatusEnum = pgEnum('store_status', STORE_STATUSES);
export const productStatusEnum = pgEnum('product_status', PRODUCT_STATUSES);
export const assetStateEnum = pgEnum('asset_state', ASSET_STATES);
export const paymentProviderEnum = pgEnum('payment_provider', PAYMENT_PROVIDER_KINDS);
export const paymentAccountStatusEnum = pgEnum('payment_account_status', PAYMENT_ACCOUNT_STATUSES);
export const entitlementStateEnum = pgEnum('entitlement_state', ENTITLEMENT_STATES);
export const outboxStatusEnum = pgEnum('outbox_status', OUTBOX_STATUSES);
export const auditActorTypeEnum = pgEnum('audit_actor_type', AUDIT_ACTOR_TYPES);

// State machines (plan section 6) - single source of truth is packages/shared/src/states.ts.
export const orderStatusEnum = pgEnum('order_status', ORDER_STATES);
export const paymentStatusEnum = pgEnum('payment_status', PAYMENT_STATES);
export const credentialStatusEnum = pgEnum('credential_status', CREDENTIAL_STATES);
export const credentialChallengeStatusEnum = pgEnum('credential_challenge_status', [
  'issued',
  'verified',
  'expired',
]);
export const refundStatusEnum = pgEnum('refund_status', REFUND_STATES);
