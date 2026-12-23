/**
 * Checkout, payment-account and order schemas (M3 design, docs/M3_DESIGN.md).
 *
 * `PAYMENT_PROVIDER_IDS` is deliberately a literal duplicate of `PAYMENT_PROVIDER_KINDS`
 * (`packages/db/src/schema/enums.ts`) and of `PaymentProviderId` (`packages/payments/src/
 * adapter.ts`), for the same layering reason `MAX_CART_LINES` is duplicated in `cart.ts`:
 * `@veilcommerce/db` and `@veilcommerce/payments` both already depend on `@veilcommerce/shared`,
 * so importing either back here would be a cycle. All three are pinned equal by
 * `payments.test.ts`, `packages/db/src/index.test.ts` and `packages/payments/src/adapter.test.ts`.
 */
import { z } from 'zod';

import { emailSchema, idempotencyKeySchema, uuidSchema } from '../schemas.js';
import { cartQuoteBodySchema } from './cart.js';

/**
 * Order matches the Postgres `payment_provider` enum's actual append history (`fake`, `coinbase`,
 * `btcpay` from `0000_init.sql`; `hushh` appended by `0004_hushh_provider.sql`; the last two
 * appended by `0007_request_network_provider.sql`) - `ALTER TYPE ... ADD VALUE` can only append,
 * never reorder, so this array's order is cosmetic for every consumer except that migration
 * generator diff, which this keeps boring.
 */
export const PAYMENT_PROVIDER_IDS = [
  'fake',
  'coinbase',
  'btcpay',
  'hushh',
  'request-network',
  'onchain-watcher',
] as const;
export type PaymentProviderIdLiteral = (typeof PAYMENT_PROVIDER_IDS)[number];
export const paymentProviderIdSchema = z.enum(PAYMENT_PROVIDER_IDS);

/** Providers a buyer may select at checkout today (ADR-0007, ADR-0009); the rest are `planned`. */
export const CHECKOUT_PROVIDER_IDS = [
  'fake',
  'request-network',
  'onchain-watcher',
  'hushh',
] as const satisfies readonly PaymentProviderIdLiteral[];
export const checkoutProviderIdSchema = z.enum(CHECKOUT_PROVIDER_IDS);

const httpUrlSchema = z.url({ protocol: /^https?$/ }).max(2048);

/**
 * `POST /v1/public/stores/:slug/checkout`. Extends the M2 cart-quote body (plan section 6, step 1
 * and 2): the cart is re-priced exactly as `cart/quote` does, then an order snapshot and a
 * payment-provider invoice are created in one idempotent call.
 */
export const checkoutBodySchema = cartQuoteBodySchema.extend({
  customerEmail: emailSchema,
  /** Governs BOTH the order and its first payment attempt (`orders`/`payment_attempts` each have
   * their own `unique(store_id, idempotency_key)`); a retry with the same key returns the same
   * pair rather than creating a second order or a second invoice (plan section 6, step 2). */
  idempotencyKey: idempotencyKeySchema,
  /** The store must have an ACTIVE `payment_accounts` row for this provider; `fake` additionally
   * requires a non-production environment (ADR-0012's `createStorage` guard, same shape). */
  provider: checkoutProviderIdSchema,
  returnUrl: httpUrlSchema,
  cancelUrl: httpUrlSchema,
});
export type CheckoutBody = z.infer<typeof checkoutBodySchema>;
export type CheckoutBodyInput = z.input<typeof checkoutBodySchema>;

/**
 * `POST /v1/stores/:id/payment-accounts` and `PATCH .../:accountId`. `settlementConfig` is
 * provider-specific and NEVER secret (payment_accounts.settlement_config comment); `apiKey` is
 * the one field that IS secret and is sealed into `secret_ref` by the route, never persisted in
 * plain form and never read back by any GET.
 */
export const hushhSettlementConfigSchema = z.strictObject({
  recipient: z.string().trim().min(1).max(256),
  /** Canonical decimal string; validated again by `quoteNight`'s `parseDecimalRate`. */
  nightPerCurrencyUnit: z.string().trim().min(1).max(32),
  displayName: z.string().trim().min(1).max(256).optional(),
});
export type HushhSettlementConfig = z.infer<typeof hushhSettlementConfigSchema>;

export const requestNetworkSettlementConfigSchema = z.strictObject({
  /** Merchant-owned payee wallet address the invoice settles to; never a platform address. */
  payeeAddress: z.string().trim().min(1).max(128),
});
export type RequestNetworkSettlementConfig = z.infer<typeof requestNetworkSettlementConfigSchema>;

export const onchainWatcherSettlementConfigSchema = z.strictObject({
  payeeAddress: z.string().trim().min(1).max(128),
});
export type OnchainWatcherSettlementConfig = z.infer<typeof onchainWatcherSettlementConfigSchema>;

/**
 * `externalAccountRef` is the provider's own account identifier and is NOT secret (plan section 4:
 * "merchant-owned account identifier at the provider"): a Request Network Client ID, a Hushh
 * `.night` name holder's registry name, a BTCPay store id. `apiKey` is optional because `hushh`
 * needs none (the chain itself is the credential) while `request-network` does.
 */
export const createPaymentAccountBodySchema = z.object({
  provider: paymentProviderIdSchema,
  externalAccountRef: z.string().trim().min(1).max(256),
  /** Sealed server-side into `secret_ref`; this field is write-only and never returned. */
  apiKey: z.string().trim().min(1).max(4096).optional(),
  settlementConfig: z
    .union([
      hushhSettlementConfigSchema,
      requestNetworkSettlementConfigSchema,
      onchainWatcherSettlementConfigSchema,
    ])
    .optional(),
});
export type CreatePaymentAccountBody = z.infer<typeof createPaymentAccountBodySchema>;

export const updatePaymentAccountBodySchema = z.object({
  apiKey: z.string().trim().min(1).max(4096).optional(),
  settlementConfig: z
    .union([
      hushhSettlementConfigSchema,
      requestNetworkSettlementConfigSchema,
      onchainWatcherSettlementConfigSchema,
    ])
    .optional(),
  status: z.enum(['pending', 'active', 'disabled']).optional(),
});
export type UpdatePaymentAccountBody = z.infer<typeof updatePaymentAccountBodySchema>;

export const orderIdParamsSchema = z.object({ orderId: uuidSchema });

// ---------------------------------------------------------------------------
// DTOs. Amounts are decimal strings (bigint does not survive JSON.stringify). Buyer-facing shapes
// never carry `providerData`, `secretRef` or any object/account id.
// ---------------------------------------------------------------------------

export interface AssetAmountDto {
  asset: string;
  network: string;
  /** Integer base units as a decimal string. */
  amountBaseUnits: string;
  decimals: number;
}

export interface PaymentAttemptDto {
  id: string;
  provider: string;
  status: string;
  expected: AssetAmountDto;
  expiresAt: string;
  checkoutUrl: string | null;
  payTo: { address: string; asset: string; network: string; amountBaseUnits: string } | null;
  /** Buyer-facing, non-secret pay instructions (string values only); absent for hosted checkout. */
  payInstructions: Record<string, string> | null;
}

export interface OrderDto {
  id: string;
  status: string;
  totalMinor: string;
  currency: string;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
}

/** One redeemable download (M4 design, docs/M4_DESIGN.md §5/§8): never an object key, always a token URL. */
export interface DownloadLinkDto {
  fileName: string;
  url: string;
}

export interface CheckoutResultDto {
  order: OrderDto;
  paymentAttempt: PaymentAttemptDto;
  /** Present once the order is `fulfilled` (M4); a fresh token is minted on every call that asks. */
  downloads: DownloadLinkDto[];
  /** Active digital entitlements the buyer may claim a privacy credential for (M5). */
  entitlements: { id: string }[];
}

/**
 * Optional Midnight privacy credential for one entitlement (M5 design, docs/M5_DESIGN.md §5; plan
 * section 6 step 7: "separate from order delivery"). `status` is one of `@veilcommerce/shared`'s
 * `CREDENTIAL_STATES` (`unclaimed`/`issuing`/`active`/`issue_failed`/`revoked`); kept as `string`
 * here rather than importing that enum, the same `@veilcommerce/db` already depends on
 * `@veilcommerce/shared` layering reason documented at the top of this file. Never the holder
 * secret or an unredacted ledger artefact - only what the buyer themselves already submitted.
 */
export interface PrivacyCredentialDto {
  id: string;
  entitlementId: string;
  status: string;
  /** The commitment the server stored for this entitlement (first-submitted wins). */
  commitment: string;
  createdAt: string;
}

/** Buyer-facing credential state for one active entitlement; the scope is what the island commits to. */
export interface CredentialDescriptorDto {
  entitlementId: string;
  scopeHex: string;
  networkId: string | null;
  contractAddress: string | null;
  claimed: boolean;
  credentialStatus: string | null;
  /** The claimed commitment (public on-chain calldata), null before a claim. */
  commitment: string | null;
}

export interface CredentialChallengeDto {
  challengeId: string;
  challenge: string;
  epoch: string;
  deadline: number;
  deadlineAt: string;
  scopeHex: string;
  entitlementIdHex: string;
  proofRecordHex: string;
  contractAddress: string;
  networkId: string;
}

/**
 * A server-issued one-time nonce the holder signs over to claim a credential (THREAT_MODEL T11).
 * Distinct from `CredentialChallengeDto`, which is the verifier flow for an already-active
 * credential; this one exists BEFORE any credential does.
 */
export interface ClaimChallengeDto {
  challenge: string;
  expiresAt: string;
}

export interface CredentialChallengeStatusDto {
  challengeId: string;
  status: 'issued' | 'verified' | 'expired';
  deadline: number;
  verifiedAt: string | null;
}

/** Merchant dashboard projection: adds nothing secret, but does add the `storeId` the buyer never sees. */
export interface MerchantOrderDto extends OrderDto {
  storeId: string;
  itemCount: number;
  /** Tracked separately from delivery (M4 design, docs/M4_DESIGN.md §6). */
  refundStatus: string;
}

export interface PaymentAccountDto {
  id: string;
  storeId: string;
  provider: string;
  externalAccountRef: string;
  status: string;
  /** True once an `apiKey` has been sealed into `secret_ref`; the key itself is never returned. */
  hasApiKey: boolean;
  settlementConfig: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}
