/**
 * Payment adapter contract (plan section 6, "Adapter contract").
 *
 * M0 ships ONLY the interface and normalized types. Concrete adapters (a visibly labelled FAKE
 * simulation adapter for tests and the USDC sandbox adapter) are M3 work. Nothing in this package
 * talks to a provider yet.
 *
 * Design rules carried by these types:
 * - The payment provider is the settlement authority; a frontend redirect is never evidence.
 * - Amounts are integer base units (bigint) with explicit asset + network; no floats.
 * - Adapters normalize provider states into {@link PaymentState} but must keep raw sensitive
 *   payloads out of logs and out of these normalized objects.
 * - Every webhook is authenticated against the merchant account scope (`accountRef`) and must
 *   surface a durable `eventId` so duplicates can be rejected at the database level.
 */
import type { PaymentProviderIdLiteral, PaymentState } from '@veilcommerce/shared';

/**
 * Identifier of a supported provider implementation. `fake` is a SIMULATION for tests only.
 * `hushh` is "Pay with Hushh - NIGHT on Midnight testnet" (`@veilcommerce/payments-hushh`): a
 * chain-watched, non-custodial adapter for the Midnight test networks; NIGHT there has no monetary
 * value and the adapter refuses any network id containing `mainnet`. `request-network` and
 * `onchain-watcher` are the M3 USDC sandbox adapters (ADR-0007); `coinbase` is parked (ADR-0007
 * decision 4), declared in the shared enum but not implemented by this package.
 *
 * Re-exported from `@veilcommerce/shared` (this package already depends on it for
 * {@link PaymentState}) rather than hand-declared, so the two can never drift; see
 * `packages/db/src/schema/enums.ts` for the same collapse on the database side.
 */
export type PaymentProviderId = PaymentProviderIdLiteral;

/** Exact token/network amount. `amountBaseUnits` is in the asset's base units (e.g. 6 dp for USDC). */
export interface AssetAmount {
  /** Asset symbol as understood by the provider, e.g. "USDC", "BTC". */
  readonly asset: string;
  /** Network / chain identifier as understood by the provider, e.g. "base", "ethereum", "lightning". */
  readonly network: string;
  /** Integer base units; never a float. */
  readonly amountBaseUnits: bigint;
  /** Number of decimals of the asset on this network (for display and for conversion checks). */
  readonly decimals: number;
}

/** Request to create a merchant-scoped invoice for one order payment attempt. */
export interface InvoiceInput {
  /** Merchant payment account reference (platform-side id, resolves to encrypted provider credentials). */
  readonly accountRef: string;
  /** Platform order id (UUID). Not exposed on-chain; may be sent to the provider as metadata. */
  readonly orderId: string;
  /** Platform payment attempt id (UUID); used to correlate webhooks and reconciliation. */
  readonly paymentAttemptId: string;
  /** Pricing currency snapshot of the order (ISO 4217), e.g. "USD", in minor units. */
  readonly priceCurrency: string;
  readonly priceAmountMinor: bigint;
  /** Expected settlement asset and amount the buyer must pay. */
  readonly expected: AssetAmount;
  /** Absolute expiry for the invoice; late payments go to the exception flow. */
  readonly expiresAt: Date;
  /** Where the provider should send the buyer after hosted checkout (never trusted as proof). */
  readonly returnUrl: string;
  /** Where the provider should send the buyer if they abandon checkout. */
  readonly cancelUrl: string;
  /** Short, non-sensitive description shown on provider-hosted pages (no emails, no PII). */
  readonly description?: string | undefined;
}

/** Normalized invoice returned by {@link PaymentAdapter.createInvoice}. */
export interface Invoice {
  readonly provider: PaymentProviderId;
  readonly accountRef: string;
  /** Provider's own invoice/charge id; unique per (provider, accountRef). */
  readonly providerInvoiceId: string;
  readonly paymentAttemptId: string;
  readonly expected: AssetAmount;
  readonly expiresAt: Date;
  /** Provider-hosted checkout URL, if the provider hosts checkout. */
  readonly hostedUrl?: string | undefined;
  /** Verified pay-to instructions when the provider exposes a direct address instead. */
  readonly payTo?:
    | {
        readonly address: string;
        readonly asset: string;
        readonly network: string;
        readonly amountBaseUnits: bigint;
      }
    | undefined;
  readonly state: PaymentState;
  readonly createdAt: Date;
  /**
   * Buyer-facing, NON-SECRET instructions the checkout page may render verbatim (string values
   * only, so they survive JSON and query-string transport). Adapters whose buyers build the
   * payment themselves put everything the buyer needs here, e.g. Hushh: `networkId`,
   * `vaultAddress`, `commitmentHex`, `rhoHex`, `amountBaseUnits`, `merchantTipPk`,
   * `merchantBoxPkHex`, `expiresAt`. Nothing in here may let anyone other than the merchant claim
   * or redirect funds. Absent for hosted-checkout providers.
   */
  readonly payInstructions?: Readonly<Record<string, string>> | undefined;
  /**
   * Provider-specific material the CALLER must persist on `payment_attempts.provider_data` so a
   * later `getInvoice`, reconciliation or merchant recovery can reproduce the attempt (e.g. Hushh:
   * `rhoHex`, `merchantTipPk`, `merchantRecipient`, `registryAddress`, `vaultAddress`). It is
   * sensitive-but-not-secret: never log it, never return it from public endpoints, never store
   * raw provider payloads or API keys in it. Adapters stay stateless, so this is the only place
   * such state travels.
   */
  readonly providerData?: Readonly<Record<string, string>> | undefined;
}

/** Normalized, authenticated provider webhook event. */
export interface VerifiedEvent {
  readonly provider: PaymentProviderId;
  readonly accountRef: string;
  /** Durable provider event id; persisted before acknowledging (unique per provider+account). */
  readonly eventId: string;
  /** Provider event type (raw string; adapters document which types they emit). */
  readonly type: string;
  readonly providerInvoiceId: string;
  /** Provider timestamp for the event, used for replay-window checks. */
  readonly occurredAt: Date;
  /** Normalized state the provider is reporting; callers reconcile with transition guards. */
  readonly state: PaymentState;
  /** Amount actually observed by the provider, if present in the event. */
  readonly received?: AssetAmount | undefined;
  /** Hash (hex) of the raw body for audit; never the raw body itself. */
  readonly payloadDigest: string;
}

/** Authoritative invoice state as fetched from the provider (used for reconciliation). */
export interface InvoiceStatus {
  readonly provider: PaymentProviderId;
  readonly accountRef: string;
  readonly providerInvoiceId: string;
  readonly state: PaymentState;
  readonly expected: AssetAmount;
  /** Total actually received so far (may be partial or in excess; both are exceptions). */
  readonly received?: AssetAmount | undefined;
  /** Number of confirmations / finality indicator when the provider exposes one. */
  readonly confirmations?: number | undefined;
  /** Whether the provider considers the payment final for the configured policy. */
  readonly final: boolean;
  /** Provider-side transaction reference(s), when final. Not logged at debug level. */
  readonly settlementRefs?: readonly string[] | undefined;
  readonly expiresAt: Date;
  readonly fetchedAt: Date;
}

/**
 * Adapter contract every provider integration implements (M3). Implementations must be
 * stateless with respect to the database and must never pool funds or hold merchant keys.
 */
export interface PaymentAdapter {
  readonly provider: PaymentProviderId;
  /** True only for simulation adapters; UIs must label results from such adapters as fake. */
  readonly isSimulation: boolean;

  /**
   * Create a merchant-scoped invoice. `idempotencyKey` must be forwarded to the provider where
   * supported so retries never create duplicate invoices.
   */
  createInvoice(input: InvoiceInput, idempotencyKey: string): Promise<Invoice>;

  /**
   * Authenticate a raw webhook request (signature, account scope, timestamp/replay window) and
   * normalize it. Must reject on any verification failure with `WEBHOOK_SIGNATURE_INVALID`.
   * Providers without webhooks (chain-watched adapters such as `hushh`) reject EVERY call with
   * `PAYMENT_WEBHOOKS_UNSUPPORTED`; their settlement is discovered by polling {@link getInvoice}.
   */
  verifyWebhook(
    rawBody: Uint8Array,
    headers: Record<string, string>,
    accountRef: string,
  ): Promise<VerifiedEvent>;

  /** Fetch the authoritative invoice state from the provider for reconciliation. */
  getInvoice(accountRef: string, invoiceId: string): Promise<InvoiceStatus>;
}

/** Marker so callers can discover adapters at runtime without importing implementations. */
export const PAYMENT_ADAPTER_IMPLEMENTATION_STATUS = {
  fake: 'implemented (SIMULATION, @veilcommerce/payments fake.ts) - deterministic, tests and local demos only',
  'request-network':
    'implemented (@veilcommerce/payments request-network.ts) against the documented Request Network API, Sepolia sandbox; never exercised against the live API (ADR-0007 owner confirmations pending)',
  'onchain-watcher':
    'implemented (@veilcommerce/payments onchain-watcher.ts) - exact-amount USDC transfer watcher over two independent RPC sources, Base Sepolia sandbox; never exercised against a live RPC endpoint',
  coinbase: 'planned (parked, not rejected: ADR-0007 decision 4 - revisit if a US/SG entity forms)',
  btcpay: 'planned (P1)',
  hushh:
    'implemented for Midnight testnets (localnet/preprod) in @veilcommerce/payments-hushh - chain-watched, no webhooks',
} as const satisfies Record<PaymentProviderId, string>;

/** Providers whose adapter is implemented (anything else is `planned ...`). */
export const IMPLEMENTED_PAYMENT_PROVIDERS = (
  Object.keys(PAYMENT_ADAPTER_IMPLEMENTATION_STATUS) as PaymentProviderId[]
).filter((id) => PAYMENT_ADAPTER_IMPLEMENTATION_STATUS[id].startsWith('implemented'));
