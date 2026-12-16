/**
 * `request-network` adapter (ADR-0007 decision 1): the primary M3 USDC sandbox adapter, against
 * Request Network's non-custodial payment-request API on Sepolia.
 *
 * IMPORTANT - owner-blocked, documented in docs/M3_REPORT.md: this adapter is built to the shape
 * ADR-0007's research spike documented (raw-body `x-request-network-signature` HMAC-SHA256,
 * `x-request-network-delivery` dedupe header, `payment.confirmed` as the only settlement signal,
 * `metadata.protocolFee`), but it has never been exercised against the live API - that needs a
 * human wallet sign-in to dashboard.request.network (ADR-0007 "Required confirmations"), which
 * nothing in this repository can do. `RequestNetworkTransport` is injectable so the adapter's
 * state-machine logic (what follows from which webhook/status) is fully unit-testable without the
 * network; `fetchRequestNetworkTransport` is the default, real-HTTP implementation, and its exact
 * request/response shapes are the one part of this file that must be confirmed against Request
 * Network's current docs before this adapter is pointed at anything but a test transport.
 *
 * Chain pinning (ADR-0007 decision 1): `chainId` is Sepolia (11155111) and nothing else - the
 * constructor refuses any other value, matching "pin chainId to Sepolia in every non-production
 * environment and refuse to start otherwise" with no carve-out, because M3 has no production
 * payment flow to carve out (plan section 1: no mainnet funds before legal review).
 *
 * One adapter instance is scoped to ONE merchant `payment_accounts` row, constructed by
 * `apps/api/src/payments.ts` after unsealing that account's secrets - never multi-tenant, so
 * `verifyWebhook` and `getInvoice` need no account lookup of their own; the `accountRef` parameter
 * on every method is an assertion that the caller is still talking about the account this instance
 * was built for, not a lookup key.
 *
 * Scope note (M3_DESIGN): this adapter accepts `expected.asset === 'USDC'` only. Converting a
 * store's priced currency into USDC base units (a live FX problem for any non-USD store) is
 * checkout orchestration, not this file's job; M3 ships USD stores 1:1 with USDC (1 USD = 1.000000
 * USDC) and documents non-USD stores as NOT_IMPLEMENTED for this provider.
 */
import { AppError, type PaymentState } from '@veilcommerce/shared';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import type {
  AssetAmount,
  Invoice,
  InvoiceInput,
  InvoiceStatus,
  PaymentAdapter,
  VerifiedEvent,
} from './adapter.js';

export const REQUEST_NETWORK_SEPOLIA_CHAIN_ID = 11_155_111;
export const REQUEST_NETWORK_SEPOLIA_NETWORK = 'ethereum-sepolia';
const DEFAULT_BASE_URL = 'https://api.request.network';

export interface RequestNetworkCreateInput {
  accountRef: string;
  apiKey?: string | undefined;
  payeeAddress: string;
  chainId: number;
  /** Integer base units as a decimal string; never a float. */
  amountBaseUnits: string;
  token: string;
  /** Platform payment-attempt id, sent as opaque metadata; never parsed by us from the response. */
  reference: string;
  returnUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
}

export interface RequestNetworkCreateResult {
  requestId: string;
  /** Hosted payment page, when Request Network provides one. */
  payLink?: string | undefined;
  /** Live fee read from the request (ADR-0007: "store the live metadata.protocolFee"). */
  protocolFee?: string | undefined;
}

export type RequestNetworkStatus =
  'pending' | 'partially_paid' | 'confirmed' | 'expired' | 'cancelled';

export interface RequestNetworkStatusResult {
  status: RequestNetworkStatus;
  requestedAmount: string;
  amountPaid: string;
  token: string;
  decimals: number;
  expiresAt: string;
  protocolFee?: string | undefined;
  confirmations?: number | undefined;
}

/** Injectable so the adapter's logic is testable without the network (see file header). */
export interface RequestNetworkTransport {
  createPaymentRequest(input: RequestNetworkCreateInput): Promise<RequestNetworkCreateResult>;
  getPaymentRequest(
    accountRef: string,
    apiKey: string | undefined,
    requestId: string,
  ): Promise<RequestNetworkStatusResult>;
}

/**
 * Default HTTP transport. Endpoint paths are the research spike's best understanding
 * (docs/spikes/payment-provider-spike.md), NOT verified against a live sandbox - see the file
 * header. Do not point this at production without re-confirming against current docs.
 */
export function fetchRequestNetworkTransport(
  baseUrl: string = DEFAULT_BASE_URL,
  fetchImpl: typeof fetch = fetch,
): RequestNetworkTransport {
  function authHeaders(apiKey: string | undefined): Record<string, string> {
    return apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  }

  return {
    async createPaymentRequest(input) {
      const response = await fetchImpl(`${baseUrl}/v2/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeaders(input.apiKey) },
        body: JSON.stringify({
          clientId: input.accountRef,
          payee: input.payeeAddress,
          chainId: input.chainId,
          amount: input.amountBaseUnits,
          token: input.token,
          reference: input.reference,
          returnUrl: input.returnUrl,
          cancelUrl: input.cancelUrl,
          idempotencyKey: input.idempotencyKey,
        }),
      });
      if (!response.ok) {
        throw new AppError(
          'UPSTREAM_UNAVAILABLE',
          `Request Network createPaymentRequest failed (${response.status})`,
        );
      }
      const body = (await response.json()) as {
        requestId: string;
        payLink?: string;
        metadata?: { protocolFee?: string };
      };
      return {
        requestId: body.requestId,
        payLink: body.payLink,
        protocolFee: body.metadata?.protocolFee,
      };
    },
    async getPaymentRequest(accountRef, apiKey, requestId) {
      const response = await fetchImpl(`${baseUrl}/v2/request/${encodeURIComponent(requestId)}`, {
        method: 'GET',
        headers: { 'content-type': 'application/json', ...authHeaders(apiKey) },
      });
      if (!response.ok) {
        throw new AppError(
          'UPSTREAM_UNAVAILABLE',
          `Request Network getPaymentRequest failed (${response.status})`,
        );
      }
      const body = (await response.json()) as {
        status: RequestNetworkStatus;
        requestedAmount: string;
        amountPaid: string;
        token: string;
        decimals: number;
        expiresAt: string;
        metadata?: { protocolFee?: string };
        confirmations?: number;
      };
      return {
        status: body.status,
        requestedAmount: body.requestedAmount,
        amountPaid: body.amountPaid,
        token: body.token,
        decimals: body.decimals,
        expiresAt: body.expiresAt,
        protocolFee: body.metadata?.protocolFee,
        confirmations: body.confirmations,
      };
    },
  };
}

export interface RequestNetworkAdapterOptions {
  /** Request Network Client ID - non-secret, `payment_accounts.external_account_ref`. */
  accountRef: string;
  /** Optional bearer token, if the account's connect model requires one. */
  apiKey?: string | undefined;
  /** Merchant-owned payee wallet address; settlement always goes here, never to a platform wallet. */
  payeeAddress: string;
  /** Per-account webhook secret Request Network issued when the platform registered the webhook. */
  webhookSecret: string;
  /** Sepolia only in M3 (ADR-0007); any other value throws at construction. */
  chainId?: number | undefined;
  transport?: RequestNetworkTransport | undefined;
  clock?: (() => Date) | undefined;
}

/** `payment.confirmed` is the only settlement signal (ADR-0007); everything else maps away from it. */
function stateFromStatus(status: RequestNetworkStatus): PaymentState {
  switch (status) {
    case 'confirmed':
      return 'settled';
    case 'expired':
      return 'expired';
    case 'cancelled':
      return 'failed';
    case 'partially_paid':
      // Never automatic fulfilment on a partial payment (ADR-0007 decision 1).
      return 'exception';
    case 'pending':
      return 'pending';
  }
}

export function createRequestNetworkAdapter(options: RequestNetworkAdapterOptions): PaymentAdapter {
  const chainId = options.chainId ?? REQUEST_NETWORK_SEPOLIA_CHAIN_ID;
  if (chainId !== REQUEST_NETWORK_SEPOLIA_CHAIN_ID) {
    throw new AppError(
      'FORBIDDEN',
      `createRequestNetworkAdapter: M3 pins chainId to Sepolia (${REQUEST_NETWORK_SEPOLIA_CHAIN_ID}); got ${chainId}`,
      { details: { provider: 'request-network', chainId } },
    );
  }
  if (options.webhookSecret.length === 0) {
    throw new AppError(
      'VALIDATION_FAILED',
      'createRequestNetworkAdapter: webhookSecret is required',
    );
  }
  const transport = options.transport ?? fetchRequestNetworkTransport();
  const clock = options.clock ?? (() => new Date());
  const accountRef = options.accountRef;

  function assertAccount(calledWith: string): void {
    if (calledWith !== accountRef) {
      throw new AppError('NOT_FOUND', 'this adapter instance is not scoped to the given account');
    }
  }

  async function createInvoice(input: InvoiceInput, idempotencyKey: string): Promise<Invoice> {
    assertAccount(input.accountRef);
    if (input.expected.asset.toUpperCase() !== 'USDC') {
      throw new AppError('VALIDATION_FAILED', 'request-network settles USDC only in M3', {
        details: { field: 'expected.asset' },
      });
    }
    if (input.expected.network !== REQUEST_NETWORK_SEPOLIA_NETWORK) {
      throw new AppError(
        'VALIDATION_FAILED',
        `expected.network must be "${REQUEST_NETWORK_SEPOLIA_NETWORK}"`,
        {
          details: { field: 'expected.network' },
        },
      );
    }
    if (input.expected.decimals !== 6) {
      throw new AppError('VALIDATION_FAILED', 'USDC has 6 decimals', {
        details: { field: 'expected.decimals' },
      });
    }
    const result = await transport.createPaymentRequest({
      accountRef,
      apiKey: options.apiKey,
      payeeAddress: options.payeeAddress,
      chainId,
      amountBaseUnits: input.expected.amountBaseUnits.toString(),
      token: 'USDC',
      reference: input.paymentAttemptId,
      returnUrl: input.returnUrl,
      cancelUrl: input.cancelUrl,
      idempotencyKey,
    });
    return {
      provider: 'request-network',
      accountRef,
      providerInvoiceId: result.requestId,
      paymentAttemptId: input.paymentAttemptId,
      expected: input.expected,
      expiresAt: input.expiresAt,
      hostedUrl: result.payLink,
      state: 'created',
      createdAt: clock(),
      providerData:
        result.protocolFee === undefined
          ? undefined
          : { requestId: result.requestId, protocolFee: result.protocolFee },
    };
  }

  async function verifyWebhook(
    rawBody: Uint8Array,
    headers: Record<string, string>,
    accountRefArg: string,
  ): Promise<VerifiedEvent> {
    assertAccount(accountRefArg);
    const signature =
      headers['x-request-network-signature'] ?? headers['X-Request-Network-Signature'];
    const deliveryId =
      headers['x-request-network-delivery'] ?? headers['X-Request-Network-Delivery'];
    if (typeof signature !== 'string' || signature.length === 0) {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 'missing x-request-network-signature header');
    }
    if (typeof deliveryId !== 'string' || deliveryId.length === 0) {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 'missing x-request-network-delivery header');
    }
    const body = Buffer.from(rawBody);
    const expectedHex = createHmac('sha256', options.webhookSecret).update(body).digest('hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    let givenBuf: Buffer;
    try {
      givenBuf = Buffer.from(signature, 'hex');
    } catch {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 'signature is not valid hex');
    }
    if (givenBuf.length !== expectedBuf.length || !timingSafeEqual(givenBuf, expectedBuf)) {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 'signature does not match');
    }

    let parsed: z.infer<typeof webhookBodySchema>;
    try {
      parsed = webhookBodySchema.parse(JSON.parse(body.toString('utf8')));
    } catch {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 'malformed webhook payload');
    }

    const state = stateFromStatus(parsed.status);
    const received: AssetAmount | undefined =
      parsed.amountPaid === undefined
        ? undefined
        : {
            asset: 'USDC',
            network: REQUEST_NETWORK_SEPOLIA_NETWORK,
            amountBaseUnits: BigInt(parsed.amountPaid),
            decimals: 6,
          };
    return {
      provider: 'request-network',
      accountRef,
      eventId: deliveryId,
      type: parsed.event,
      providerInvoiceId: parsed.requestId,
      occurredAt: new Date(parsed.occurredAt),
      state,
      received,
      payloadDigest: createHash('sha256').update(body).digest('hex'),
    };
  }

  async function getInvoice(accountRefArg: string, invoiceId: string): Promise<InvoiceStatus> {
    assertAccount(accountRefArg);
    const status = await transport.getPaymentRequest(accountRef, options.apiKey, invoiceId);
    const state = stateFromStatus(status.status);
    return {
      provider: 'request-network',
      accountRef,
      providerInvoiceId: invoiceId,
      state,
      expected: {
        asset: status.token,
        network: REQUEST_NETWORK_SEPOLIA_NETWORK,
        amountBaseUnits: BigInt(status.requestedAmount),
        decimals: status.decimals,
      },
      received: {
        asset: status.token,
        network: REQUEST_NETWORK_SEPOLIA_NETWORK,
        amountBaseUnits: BigInt(status.amountPaid),
        decimals: status.decimals,
      },
      confirmations: status.confirmations,
      // Final from the PROVIDER's perspective (its own status will not change further), not our
      // internal PaymentState machine: `partially_paid` maps to `exception` but Request Network may
      // still move it to `confirmed` or `expired`, so it is not final here.
      final:
        status.status === 'confirmed' ||
        status.status === 'expired' ||
        status.status === 'cancelled',
      settlementRefs: undefined,
      expiresAt: new Date(status.expiresAt),
      fetchedAt: clock(),
    };
  }

  return {
    provider: 'request-network',
    isSimulation: false,
    createInvoice,
    verifyWebhook,
    getInvoice,
  };
}

const webhookBodySchema = z.object({
  requestId: z.string().min(1).max(4096),
  event: z.string().min(1).max(128),
  status: z.enum(['pending', 'partially_paid', 'confirmed', 'expired', 'cancelled']),
  amountPaid: z.string().regex(/^\d+$/).optional(),
  occurredAt: z.iso.datetime(),
});
