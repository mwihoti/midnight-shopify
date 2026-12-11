// Stateless invoice handle: `hushh1:<commitmentHex 64>:<amountBaseUnits>:<expiresAtUnixSeconds>`.
//
// The Hushh chain has no invoice object, so `providerInvoiceId` must carry everything `getInvoice` needs
// to classify the on-chain tip: which commitment to look for, how much was expected and when the offer
// expired. The handle is self-describing and tamper-evident only in the sense that a modified handle
// points at a different commitment / expectation; callers persist it on payment_attempts and treat it as
// opaque. `rho` is deliberately NOT in the handle (it travels in providerData).
import { AppError } from '@veilcommerce/shared';
import { z } from 'zod';

import { UINT64_MAX, fieldToHex, hexToField } from '../common/encoding.js';

export const HUSHH_INVOICE_HANDLE_PREFIX = 'hushh1';
/** Unix seconds must fit a JS Date exactly; 2^53-1 ms ≈ year 285616, so cap at 10 digits (year 2286). */
const MAX_UNIX_SECONDS = 9_999_999_999n;

export interface InvoiceHandle {
  /** 64 lower-case hex characters, most-significant byte first (see fieldToHex). */
  readonly commitmentHex: string;
  readonly commitment: bigint;
  /** Expected tip amount in NIGHT base units (1 NIGHT = 1e6); 1 .. 2^64-1. */
  readonly amountBaseUnits: bigint;
  /** Offer expiry, second precision. */
  readonly expiresAt: Date;
  readonly expiresAtUnixSeconds: number;
}

const HANDLE_RE = /^hushh1:([0-9a-f]{64}):(0|[1-9][0-9]{0,19}):(0|[1-9][0-9]{0,9})$/;

export const invoiceHandleSchema = z
  .string()
  .max(128)
  .transform((raw, ctx): InvoiceHandle => {
    const m = HANDLE_RE.exec(raw);
    if (!m) {
      ctx.addIssue({
        code: 'custom',
        message: `expected ${HUSHH_INVOICE_HANDLE_PREFIX}:<64 hex>:<amount>:<unixSeconds>`,
      });
      return z.NEVER;
    }
    const [, commitmentHex, amountStr, expStr] = m as unknown as [string, string, string, string];
    const amountBaseUnits = BigInt(amountStr);
    if (amountBaseUnits === 0n) {
      ctx.addIssue({ code: 'custom', message: 'amount must be positive' });
      return z.NEVER;
    }
    if (amountBaseUnits > UINT64_MAX) {
      ctx.addIssue({ code: 'custom', message: 'amount exceeds Uint<64>' });
      return z.NEVER;
    }
    const exp = BigInt(expStr);
    if (exp === 0n || exp > MAX_UNIX_SECONDS) {
      ctx.addIssue({ code: 'custom', message: 'expiry out of range' });
      return z.NEVER;
    }
    return {
      commitmentHex,
      commitment: hexToField(commitmentHex),
      amountBaseUnits,
      expiresAt: new Date(Number(exp) * 1000),
      expiresAtUnixSeconds: Number(exp),
    };
  });

export interface EncodeInvoiceHandleInput {
  readonly commitment: bigint;
  readonly amountBaseUnits: bigint;
  /** Date (truncated to whole seconds) or unix seconds. */
  readonly expiresAt: Date | number;
}

/** Whole unix seconds for a Date (floor), rejecting invalid dates. */
export function toUnixSeconds(date: Date): number {
  const ms = date.getTime();
  if (!Number.isFinite(ms)) throw new RangeError('invalid date');
  return Math.floor(ms / 1000);
}

export function encodeInvoiceHandle(input: EncodeInvoiceHandleInput): string {
  if (input.amountBaseUnits <= 0n || input.amountBaseUnits > UINT64_MAX) {
    throw new RangeError('amountBaseUnits must be 1 .. 2^64-1');
  }
  const exp =
    typeof input.expiresAt === 'number' ? input.expiresAt : toUnixSeconds(input.expiresAt);
  if (!Number.isInteger(exp) || exp <= 0 || BigInt(exp) > MAX_UNIX_SECONDS) {
    throw new RangeError('expiresAt out of range');
  }
  return `${HUSHH_INVOICE_HANDLE_PREFIX}:${fieldToHex(input.commitment)}:${input.amountBaseUnits.toString()}:${exp}`;
}

/** Parse a handle or throw `AppError(VALIDATION_FAILED)` (never echoes the raw handle in the message). */
export function decodeInvoiceHandle(handle: string): InvoiceHandle {
  const parsed = invoiceHandleSchema.safeParse(handle);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', 'invalid hushh invoice handle', {
      details: { issues: parsed.error.issues.map((i) => i.message) },
    });
  }
  return parsed.data;
}

export function isInvoiceHandle(value: unknown): value is string {
  return typeof value === 'string' && invoiceHandleSchema.safeParse(value).success;
}
