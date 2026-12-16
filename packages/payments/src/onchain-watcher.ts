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
  chainId?: number | undefined;
  /** At least two, cross-checked on every `getInvoice` call (ADR-0007). */
  rpcSources: readonly OnchainWatcherRpcSource[];
  /** Confirmations required before a sighting is treated as settled. Defaults to 2. */
  confirmations?: number | undefined;
  /** Random salt added to the requested amount, in base units; defaults to `[0, 999]`. */
  randomSaltBaseUnits?: (() => number) | undefined;
  clock?: (() => Date) | undefined;
}

const ONCHAIN_INVOICE_ID_PREFIX = 'onchain_';
const DEFAULT_SALT_RANGE = 1000;

interface OnchainInvoiceToken {
  v: 1;
  accountRef: string;
  payeeAddress: string;
  token: string;
  amountBaseUnits: string;
  decimals: number;
  expiresAt: string;
  createdAt: string;
}

function encodeInvoiceId(token: OnchainInvoiceToken): string {
  return `${ONCHAIN_INVOICE_ID_PREFIX}${Buffer.from(JSON.stringify(token), 'utf8').toString('base64url')}`;
}

function decodeInvoiceId(invoiceId: string): OnchainInvoiceToken {
  if (!invoiceId.startsWith(ONCHAIN_INVOICE_ID_PREFIX)) {
    throw new AppError('NOT_FOUND', 'unknown onchain-watcher invoice id');
  }
  try {
    const json = Buffer.from(
      invoiceId.slice(ONCHAIN_INVOICE_ID_PREFIX.length),
      'base64url',
    ).toString('utf8');
    const parsed = JSON.parse(json) as Partial<OnchainInvoiceToken>;
    if (
      parsed.v !== 1 ||
      typeof parsed.accountRef !== 'string' ||
      typeof parsed.payeeAddress !== 'string' ||
      typeof parsed.token !== 'string' ||
      typeof parsed.amountBaseUnits !== 'string' ||
      typeof parsed.decimals !== 'number' ||
      typeof parsed.expiresAt !== 'string' ||
      typeof parsed.createdAt !== 'string'
    ) {
      throw new Error('malformed onchain-watcher invoice token');
    }
    return parsed as OnchainInvoiceToken;
  } catch {
    throw new AppError('NOT_FOUND', 'unknown onchain-watcher invoice id');
  }
}

export function createOnchainWatcherAdapter(options: OnchainWatcherAdapterOptions): PaymentAdapter {
  const chainId = options.chainId ?? ONCHAIN_WATCHER_BASE_SEPOLIA_CHAIN_ID;
  if (chainId !== ONCHAIN_WATCHER_BASE_SEPOLIA_CHAIN_ID) {
    throw new AppError(
      'FORBIDDEN',
      `createOnchainWatcherAdapter: M3 pins chainId to Base Sepolia (${ONCHAIN_WATCHER_BASE_SEPOLIA_CHAIN_ID}); got ${chainId}`,
      { details: { provider: 'onchain-watcher', chainId } },
    );
  }
  if (options.rpcSources.length < 2) {
    throw new AppError(
      'VALIDATION_FAILED',
      'createOnchainWatcherAdapter: at least two independent rpcSources are required (ADR-0007)',
    );
  }
  const confirmationsRequired = options.confirmations ?? 2;
  const clock = options.clock ?? (() => new Date());
  const randomSalt =
    options.randomSaltBaseUnits ?? (() => Math.floor(Math.random() * DEFAULT_SALT_RANGE));
  const accountRef = options.accountRef;

  function assertAccount(calledWith: string): void {
    if (calledWith !== accountRef) {
      throw new AppError('NOT_FOUND', 'this adapter instance is not scoped to the given account');
    }
  }

  async function createInvoice(input: InvoiceInput, _idempotencyKey: string): Promise<Invoice> {
    assertAccount(input.accountRef);
    if (input.expected.asset.toUpperCase() !== 'USDC') {
      throw new AppError('VALIDATION_FAILED', 'onchain-watcher settles USDC only in M3', {
        details: { field: 'expected.asset' },
      });
    }
    if (input.expected.network !== ONCHAIN_WATCHER_BASE_SEPOLIA_NETWORK) {
      throw new AppError(
        'VALIDATION_FAILED',
        `expected.network must be "${ONCHAIN_WATCHER_BASE_SEPOLIA_NETWORK}"`,
        { details: { field: 'expected.network' } },
      );
    }
    const salted = input.expected.amountBaseUnits + BigInt(Math.max(0, Math.floor(randomSalt())));
    const now = clock();
    const token: OnchainInvoiceToken = {
      v: 1,
      accountRef,
      payeeAddress: options.payeeAddress,
      token: 'USDC',
      amountBaseUnits: salted.toString(),
      decimals: input.expected.decimals,
      expiresAt: input.expiresAt.toISOString(),
      createdAt: now.toISOString(),
    };
    const providerInvoiceId = encodeInvoiceId(token);
    const expected: AssetAmount = { ...input.expected, amountBaseUnits: salted };
    return {
      provider: 'onchain-watcher',
      accountRef,
      providerInvoiceId,
      paymentAttemptId: input.paymentAttemptId,
      expected,
      expiresAt: input.expiresAt,
      payTo: {
        address: options.payeeAddress,
        asset: 'USDC',
        network: ONCHAIN_WATCHER_BASE_SEPOLIA_NETWORK,
        amountBaseUnits: salted,
      },
      state: 'created',
      createdAt: now,
      payInstructions: {
        address: options.payeeAddress,
        asset: 'USDC',
        network: ONCHAIN_WATCHER_BASE_SEPOLIA_NETWORK,
        amountBaseUnits: salted.toString(),
        note: 'Send EXACTLY this amount of USDC to this address on Base Sepolia. A different amount cannot be matched to this order and will require manual support.',
      },
    };
  }

  async function verifyWebhook(): Promise<VerifiedEvent> {
    throw new AppError(
      'PAYMENT_WEBHOOKS_UNSUPPORTED',
      'onchain-watcher has no provider webhooks; settlement is discovered by polling getInvoice',
    );
  }

  async function getInvoice(accountRefArg: string, invoiceId: string): Promise<InvoiceStatus> {
    assertAccount(accountRefArg);
    const token = decodeInvoiceId(invoiceId);
    const amountBaseUnits = BigInt(token.amountBaseUnits);
    const expiresAt = new Date(token.expiresAt);
    const createdAt = new Date(token.createdAt);
    const now = clock();
    const expected: AssetAmount = {
      asset: token.token,
      network: ONCHAIN_WATCHER_BASE_SEPOLIA_NETWORK,
      amountBaseUnits,
      decimals: token.decimals,
    };

    const sightings = await Promise.all(
      options.rpcSources.map((source) =>
        source.findExactTransfer(token.payeeAddress, token.token, amountBaseUnits, createdAt),
      ),
    );
    const byTxHash = new Map<string, { count: number; observation: OnchainTransferObservation }>();
    for (const sighting of sightings) {
      if (!sighting) continue;
      const entry = byTxHash.get(sighting.txHash);
      byTxHash.set(sighting.txHash, {
        count: (entry?.count ?? 0) + 1,
        observation: sighting,
      });
    }
    const agreed = [...byTxHash.values()].find((entry) => entry.count >= 2);

    if (agreed) {
      const final = agreed.observation.confirmations >= confirmationsRequired;
      return {
        provider: 'onchain-watcher',
        accountRef,
        providerInvoiceId: invoiceId,
        state: final ? 'settled' : 'pending',
        expected,
        received: expected,
        confirmations: agreed.observation.confirmations,
        final,
        settlementRefs: final ? [agreed.observation.txHash] : undefined,
        expiresAt,
        fetchedAt: now,
      };
    }

    const expired = now > expiresAt;
    return {
      provider: 'onchain-watcher',
      accountRef,
      providerInvoiceId: invoiceId,
      state: expired ? 'expired' : 'pending',
      expected,
      final: expired,
      expiresAt,
      fetchedAt: now,
    };
  }

  return {
    provider: 'onchain-watcher',
    isSimulation: false,
    createInvoice,
    verifyWebhook,
    getInvoice,
  };
}
