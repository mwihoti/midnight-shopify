/**
 * `onchain-watcher` adapter (ADR-0007 decision 2): "DIRECT ON-CHAIN WATCHER - no provider", the
 * fallback USDC sandbox adapter on Base Sepolia, used only if Request Network access, terms or
 * testnet behaviour block M3.
 *
 * IMPORTANT - owner-blocked, documented in docs/M3_REPORT.md: this needs a live Base Sepolia RPC
 * endpoint to ever observe a real transfer; nothing in this repository can supply one.
 * `OnchainWatcherRpcSource` is injectable so the matching/confirmation logic is fully unit-testable
 * without the network.
 *
 * Scope (ADR-0007, verbatim): "exact-amount settlement only, unique minor-unit amount per open
 * invoice for binding, two independent RPC sources, configurable confirmation depth, all
 * mismatches (partial, over, late, wrong token/chain) to the exception queue. No refunds (no
 * keys)."
 *
 *   - EXACT AMOUNT BINDING: there is no invoice id on an ERC-20 transfer, so the only way to tell
 *     which open invoice an incoming transfer pays is the amount itself. `createInvoice` adds a
 *     small random salt (base units) to the requested amount and returns the SALTED amount as
 *     `expected` / `payTo.amountBaseUnits` - the buyer must send exactly that. This narrows, but
 *     does not eliminate, collision with another open invoice salted to the same amount; the
 *     adapter has no database to check uniqueness against (it is stateless, see
 *     `@veilcommerce/payments/adapter.ts`), so the caller is responsible for choosing a salt range
 *     wide enough for its concurrency, and a genuine collision lands in the exception flow when
 *     reconciliation cannot attribute a transfer to exactly one attempt - it is never auto-resolved.
 *   - TWO INDEPENDENT RPC SOURCES: `getInvoice` only reports a transfer as observed when at least
 *     two of the configured `rpcSources` agree on the same transaction hash and amount; one source
 *     is never trusted alone.
 *   - NO WEBHOOKS: there is no provider to deliver one. `verifyWebhook` always rejects with
 *     `PAYMENT_WEBHOOKS_UNSUPPORTED`, exactly like `@veilcommerce/payments-hushh`; settlement is
 *     discovered only by polling `getInvoice` (the worker's reconciliation sweep).
 */
import { AppError } from '@veilcommerce/shared';

import type {
  AssetAmount,
  Invoice,
  InvoiceInput,
  InvoiceStatus,
  PaymentAdapter,
  VerifiedEvent,
} from './adapter.js';

export const ONCHAIN_WATCHER_BASE_SEPOLIA_CHAIN_ID = 84_532;
export const ONCHAIN_WATCHER_BASE_SEPOLIA_NETWORK = 'base-sepolia';

/** A confirmed sighting of an exact-amount transfer to the payee, from one RPC source. */
export interface OnchainTransferObservation {
  txHash: string;
  confirmations: number;
  occurredAt: Date;
}

/**
 * One RPC endpoint's view. `findExactTransfer` searches for a transfer of exactly
 * `amountBaseUnits` of `token` to `payeeAddress`, created no earlier than `sinceBlockTime`.
 * Returns `null` when nothing matching has been seen (yet).
 */
export interface OnchainWatcherRpcSource {
  readonly label: string;
  findExactTransfer(
    payeeAddress: string,
    token: string,
    amountBaseUnits: bigint,
    sinceBlockTime: Date,
  ): Promise<OnchainTransferObservation | null>;
}

export interface OnchainWatcherAdapterOptions {
  accountRef: string;
  payeeAddress: string;
  /** Base Sepolia only in M3 (ADR-0007); any other value throws at construction. */
