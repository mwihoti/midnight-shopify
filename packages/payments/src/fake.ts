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
