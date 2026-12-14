/**
 * Postgres enums. The four state machines, the membership roles and the store statuses come
 * straight from `@veilcommerce/shared` (plan section 6; M1 request schemas) so the database, the
 * transition guards and the API validators can never disagree about the allowed values.
 */
import {
  CREDENTIAL_STATES,
  MEMBERSHIP_ROLES,
  ORDER_STATES,
  PAYMENT_STATES,
  REFUND_STATES,
  STORE_STATUSES,
} from '@veilcommerce/shared';
import { pgEnum } from 'drizzle-orm/pg-core';

export { MEMBERSHIP_ROLES, STORE_STATUSES };
export const PRODUCT_STATUSES = ['draft', 'published', 'archived'] as const;
/**
 * `fake` is the visibly labelled SIMULATION adapter (M3); never enabled in production.
 * `hushh` is "Pay with Hushh - NIGHT on Midnight testnet" (`@veilcommerce/payments-hushh`,
 * `drizzle/0004_hushh_provider.sql`): test networks only, a CHECK on `payment_attempts` refuses a
 * `network` containing `mainnet` for this provider.
 */
export const PAYMENT_PROVIDER_KINDS = ['fake', 'coinbase', 'btcpay', 'hushh'] as const;
export const PAYMENT_ACCOUNT_STATUSES = ['pending', 'active', 'disabled'] as const;
export const ENTITLEMENT_STATES = ['active', 'revoked'] as const;
export const OUTBOX_STATUSES = ['pending', 'processing', 'succeeded', 'failed', 'dead'] as const;
export const AUDIT_ACTOR_TYPES = ['user', 'service', 'system'] as const;

export const membershipRoleEnum = pgEnum('membership_role', MEMBERSHIP_ROLES);
export const storeStatusEnum = pgEnum('store_status', STORE_STATUSES);
export const productStatusEnum = pgEnum('product_status', PRODUCT_STATUSES);
export const paymentProviderEnum = pgEnum('payment_provider', PAYMENT_PROVIDER_KINDS);
export const paymentAccountStatusEnum = pgEnum('payment_account_status', PAYMENT_ACCOUNT_STATUSES);
export const entitlementStateEnum = pgEnum('entitlement_state', ENTITLEMENT_STATES);
export const outboxStatusEnum = pgEnum('outbox_status', OUTBOX_STATUSES);
export const auditActorTypeEnum = pgEnum('audit_actor_type', AUDIT_ACTOR_TYPES);

// State machines (plan section 6) - single source of truth is packages/shared/src/states.ts.
export const orderStatusEnum = pgEnum('order_status', ORDER_STATES);
export const paymentStatusEnum = pgEnum('payment_status', PAYMENT_STATES);
export const credentialStatusEnum = pgEnum('credential_status', CREDENTIAL_STATES);
export const refundStatusEnum = pgEnum('refund_status', REFUND_STATES);
