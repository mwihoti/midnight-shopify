/**
 * `fake` adapter (M3 design, docs/M3_DESIGN.md): a visibly labelled SIMULATION, never a provider.
 * Tests and local demos only - `createFakeAdapter` refuses to construct outside `APP_ENV=local` or
 * `NODE_ENV=test`, the same guard shape as `@veilcommerce/storage`'s non-durable drivers and
 * `@veilcommerce/payments-hushh`'s `allowSimulation` gate.
 *
 * Deliberately holds NO state of its own (the adapter contract: "implementations must be stateless
 * with respect to the database"). `providerInvoiceId` is a self-describing opaque token - the
 * expected amount, account and expiry are encoded into it - so `createInvoice` is a pure function of
 * its input (idempotent by construction, no store needed) and `getInvoice` needs nothing but the id
 * to answer whether the invoice has expired. The one thing the fake provider genuinely cannot know
 * on its own is "did the buyer pay" - there is no chain or ledger behind it - so settlement is
 * ALWAYS driven externally, by posting a signed webhook built with {@link signFakeWebhookPayload}
 * (what a test or a local demo plays the role of "the provider" to do). `getInvoice` therefore never
 * reports `settled`: polling this adapter only discovers expiry, exactly like a provider whose only
 * notification channel is its webhook.
 */
import { AppError, PAYMENT_STATES, type PaymentState } from '@veilcommerce/shared';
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

export interface FakeAdapterOptions {
  /** HMAC-SHA256 key webhook payloads are signed with. Required; never defaulted inside this file. */
  webhookSecret: string;
  clock?: (() => Date) | undefined;
  /** Defaults to `process.env.APP_ENV ?? 'local'`, same default as `@veilcommerce/payments-hushh`. */
  appEnv?: string | undefined;
  /** Defaults to `process.env.NODE_ENV ?? 'development'`. */
  nodeEnv?: string | undefined;
}

function defaultAppEnv(): string {
  const env = typeof process === 'undefined' ? undefined : process.env['APP_ENV'];
  return env === undefined || env === '' ? 'local' : env;
}

function defaultNodeEnv(): string {
  // Indexed through a widened `Record`, not `process.env.NODE_ENV` directly: Next.js's global
  // ambient types (pulled in wherever this file is typechecked alongside `apps/web`) narrow
  // `NODE_ENV` to `'development' | 'production' | 'test'`, which has no overlap with `''` and makes
  // the comparison below a compile error there even though it is reachable at runtime.
  const env =
    typeof process === 'undefined'
      ? undefined
      : (process.env as Record<string, string | undefined>)['NODE_ENV'];
  return env === undefined || env === '' ? 'development' : env;
}

const INVOICE_ID_PREFIX = 'fake_';

interface FakeInvoiceToken {
  v: 1;
  accountRef: string;
  paymentAttemptId: string;
  expected: { asset: string; network: string; amountBaseUnits: string; decimals: number };
  expiresAt: string;
  createdAt: string;
}

function encodeInvoiceId(token: FakeInvoiceToken): string {
  return `${INVOICE_ID_PREFIX}${Buffer.from(JSON.stringify(token), 'utf8').toString('base64url')}`;
}

function decodeInvoiceId(invoiceId: string): FakeInvoiceToken {
  if (!invoiceId.startsWith(INVOICE_ID_PREFIX)) {
    throw new AppError('NOT_FOUND', 'unknown fake invoice id');
  }
  try {
    const json = Buffer.from(invoiceId.slice(INVOICE_ID_PREFIX.length), 'base64url').toString(
      'utf8',
    );
    const parsed = JSON.parse(json) as Partial<FakeInvoiceToken>;
    if (
      parsed.v !== 1 ||
      typeof parsed.accountRef !== 'string' ||
      typeof parsed.paymentAttemptId !== 'string' ||
      typeof parsed.expiresAt !== 'string' ||
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.expected !== 'object' ||
      parsed.expected === null
    ) {
      throw new Error('malformed fake invoice token');
    }
    return parsed as FakeInvoiceToken;
  } catch {
    throw new AppError('NOT_FOUND', 'unknown fake invoice id');
  }
}

function assetAmountOf(expected: FakeInvoiceToken['expected']): AssetAmount {
  return {
    asset: expected.asset,
    network: expected.network,
    amountBaseUnits: BigInt(expected.amountBaseUnits),
    decimals: expected.decimals,
  };
}

/** Build the fake adapter. Throws if the process is not a sandbox / test environment. */
export function createFakeAdapter(options: FakeAdapterOptions): PaymentAdapter {
  const appEnv = options.appEnv ?? defaultAppEnv();
  const nodeEnv = options.nodeEnv ?? defaultNodeEnv();
  if (appEnv !== 'local' && nodeEnv !== 'test') {
    throw new AppError(
      'FORBIDDEN',
      `createFakeAdapter: the fake provider is a SIMULATION and is refused outside APP_ENV=local or NODE_ENV=test (got APP_ENV="${appEnv}", NODE_ENV="${nodeEnv}")`,
      { details: { provider: 'fake', appEnv, nodeEnv } },
    );
  }
  if (options.webhookSecret.length === 0) {
    throw new AppError('VALIDATION_FAILED', 'createFakeAdapter: webhookSecret is required');
  }
  const webhookSecret = options.webhookSecret;
  const clock = options.clock ?? (() => new Date());

  async function createInvoice(input: InvoiceInput, idempotencyKey: string): Promise<Invoice> {
    if (idempotencyKey.length === 0) {
      throw new AppError('VALIDATION_FAILED', 'idempotencyKey is required');
    }
    const now = clock();
    const token: FakeInvoiceToken = {
      v: 1,
      accountRef: input.accountRef,
      paymentAttemptId: input.paymentAttemptId,
      expected: {
        asset: input.expected.asset,
        network: input.expected.network,
        amountBaseUnits: input.expected.amountBaseUnits.toString(),
        decimals: input.expected.decimals,
      },
      expiresAt: input.expiresAt.toISOString(),
      createdAt: now.toISOString(),
    };
    const providerInvoiceId = encodeInvoiceId(token);
    return {
      provider: 'fake',
      accountRef: input.accountRef,
      providerInvoiceId,
      paymentAttemptId: input.paymentAttemptId,
      expected: input.expected,
      expiresAt: input.expiresAt,
      state: 'created',
      createdAt: now,
      payInstructions: {
        mode: 'simulation',
        note: 'SIMULATION - no real payment is required. This checkout settles only when a test or operator posts a signed fake webhook event.',
        providerInvoiceId,
      },
    };
  }

  async function verifyWebhook(
    rawBody: Uint8Array,
    headers: Record<string, string>,
    accountRef: string,
  ): Promise<VerifiedEvent> {
    const signatureHeader = headers['x-fake-signature'] ?? headers['X-Fake-Signature'];
    if (typeof signatureHeader !== 'string' || signatureHeader.length === 0) {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 'missing x-fake-signature header');
    }
    const body = Buffer.from(rawBody);
    const expectedHex = createHmac('sha256', webhookSecret).update(body).digest('hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    let givenBuf: Buffer;
    try {
      givenBuf = Buffer.from(signatureHeader, 'hex');
    } catch {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 'signature is not valid hex');
    }
    if (givenBuf.length !== expectedBuf.length || !timingSafeEqual(givenBuf, expectedBuf)) {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 'signature does not match');
    }

    let parsed: z.infer<typeof fakeWebhookPayloadSchema>;
    try {
      parsed = fakeWebhookPayloadSchema.parse(JSON.parse(body.toString('utf8')));
    } catch {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 'malformed webhook payload');
    }

    const token = decodeInvoiceId(parsed.providerInvoiceId);
    if (token.accountRef !== accountRef) {
      throw new AppError('WEBHOOK_SIGNATURE_INVALID', 'invoice does not belong to this account');
    }

    return {
      provider: 'fake',
      accountRef,
      eventId: parsed.eventId,
      type: parsed.type,
      providerInvoiceId: parsed.providerInvoiceId,
      occurredAt: new Date(parsed.occurredAt),
      state: parsed.state,
      received:
        parsed.received === undefined
          ? undefined
          : {
              asset: parsed.received.asset,
              network: parsed.received.network,
              amountBaseUnits: BigInt(parsed.received.amountBaseUnits),
              decimals: parsed.received.decimals,
            },
      payloadDigest: createHash('sha256').update(body).digest('hex'),
    };
  }

  async function getInvoice(accountRef: string, invoiceId: string): Promise<InvoiceStatus> {
    const token = decodeInvoiceId(invoiceId);
    if (token.accountRef !== accountRef) {
      throw new AppError('NOT_FOUND', 'unknown fake invoice id');
    }
    const now = clock();
    const expiresAt = new Date(token.expiresAt);
    const state: PaymentState = now > expiresAt ? 'expired' : 'created';
    return {
      provider: 'fake',
      accountRef,
      providerInvoiceId: invoiceId,
      state,
      expected: assetAmountOf(token.expected),
      final: state === 'expired',
      expiresAt,
      fetchedAt: now,
    };
  }

  return { provider: 'fake', isSimulation: true, createInvoice, verifyWebhook, getInvoice };
}

const fakeWebhookPayloadSchema = z.object({
  eventId: z.string().min(1).max(256),
  providerInvoiceId: z.string().min(1).max(4096),
  type: z.string().min(1).max(128),
  state: z.enum(PAYMENT_STATES),
  occurredAt: z.iso.datetime(),
  received: z
    .object({
      asset: z.string().min(1).max(32),
      network: z.string().min(1).max(64),
      amountBaseUnits: z.string().regex(/^\d+$/),
      decimals: z.number().int().min(0).max(255),
    })
    .optional(),
});

export interface SignFakeWebhookInput {
  eventId: string;
  providerInvoiceId: string;
  type: string;
  state: PaymentState;
  occurredAt?: Date | undefined;
  received?:
    { asset: string; network: string; amountBaseUnits: bigint; decimals: number } | undefined;
}

/**
 * Build a signed fake webhook request. Stands in for "the provider" in tests and local demos: the
 * caller decides the reported `state` (most commonly `settled`, with `received` matching the
 * invoice's expected amount for the happy path, or diverging to exercise the exception flow).
 */
export function signFakeWebhookPayload(
  secret: string,
  input: SignFakeWebhookInput,
): { rawBody: Buffer; headers: Record<string, string> } {
  const body = {
    eventId: input.eventId,
    providerInvoiceId: input.providerInvoiceId,
    type: input.type,
    state: input.state,
    occurredAt: (input.occurredAt ?? new Date()).toISOString(),
    ...(input.received === undefined
      ? {}
      : {
          received: {
            asset: input.received.asset,
            network: input.received.network,
            amountBaseUnits: input.received.amountBaseUnits.toString(),
            decimals: input.received.decimals,
          },
        }),
  };
  const rawBody = Buffer.from(JSON.stringify(body), 'utf8');
  const signature = createHmac('sha256', secret).update(rawBody).digest('hex');
  return {
    rawBody,
    headers: { 'content-type': 'application/json', 'x-fake-signature': signature },
  };
}
