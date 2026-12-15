/**
 * Sink token for the development upload sink (M2 design §7.3, ADR-0012 decision 3).
 *
 * The `memory` and `fs` drivers hand the browser a URL pointing at the API's own
 * `PUT /v1/uploads/:token`. That route is cookie-less, so the token IS the credential. It is an
 * HMAC-SHA256 over `{ key, maxBytes, contentType, expiresAt, nonce }` keyed by
 * `STORAGE_SINK_SECRET`, compared with `crypto.timingSafeEqual`, expiring, and accepted exactly once
 * through a nonce registry.
 *
 * Rules carried by this module:
 * - The signature covers the ENCODED payload string, so a verifier never re-serialises attacker
 *   input and canonicalisation can not drift between mint and verify.
 * - A token embeds the object key, so a token is as sensitive as an object key: never log either
 *   (THREAT_MODEL T17), and never put the key into an error message or `details`.
 * - The in-memory nonce registry is per-process, exactly like the M1 rate limiter. It is correct for
 *   one `pnpm dev` process or one test run and is NOT a replay defence across instances; the sink
 *   only ever runs with APP_ENV=local/test, where there is one process.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { AppError } from '@veilcommerce/shared';

/** Minimum length of `STORAGE_SINK_SECRET`; mirrored by the config schema (design §4). */
export const SINK_SECRET_MIN_LENGTH = 32;

/** Payload a sink token authenticates. `key` is a private object key: never render it to a client. */
export interface SinkTokenPayload {
  readonly key: string;
  readonly maxBytes: number;
  readonly contentType: string;
  readonly expiresAt: Date;
  readonly nonce: string;
}

export interface MintSinkTokenInput {
  readonly key: string;
  readonly maxBytes: number;
  readonly contentType: string;
  readonly expiresAt: Date;
  /** Defaults to 16 random bytes, hex encoded. */
  readonly nonce?: string;
}

/** Why a sink token was refused. Returned in `details.reason`; never includes the object key. */
export type SinkTokenRejection = 'malformed' | 'invalid_signature' | 'expired' | 'nonce_replayed';

/**
 * Single-use registry for sink token nonces. `consume` returns `true` the first time a nonce is
 * seen and `false` for every replay. Implementations may forget nonces once `expiresAt` has passed,
 * because an expired token is refused by the expiry check anyway.
 */
export interface SinkNonceRegistry {
  consume(nonce: string, expiresAt: Date): Promise<boolean>;
}

interface WirePayload {
  readonly key: string;
  readonly maxBytes: number;
  readonly contentType: string;
  readonly expiresAt: string;
  readonly nonce: string;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function signPayload(encodedPayload: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(encodedPayload).digest();
}

function assertSecret(secret: string): void {
  if (typeof secret !== 'string' || secret.length < SINK_SECRET_MIN_LENGTH) {
    throw new AppError(
      'VALIDATION_FAILED',
      `STORAGE_SINK_SECRET must be at least ${SINK_SECRET_MIN_LENGTH} characters`,
    );
  }
}

function rejected(reason: SinkTokenRejection): AppError {
  const code = reason === 'nonce_replayed' ? 'CONFLICT' : 'UNAUTHENTICATED';
  const message =
    reason === 'nonce_replayed'
      ? 'upload token has already been used'
      : reason === 'expired'
        ? 'upload token has expired'
        : 'upload token is not valid';
  return new AppError(code, message, { details: { reason } });
}

/** Mint a token for one upload. The returned string is a credential: never log it. */
export function mintSinkToken(input: MintSinkTokenInput, secret: string): string {
  assertSecret(secret);
  if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0) {
    throw new AppError('VALIDATION_FAILED', 'maxBytes must be a positive integer');
  }
  if (!Number.isFinite(input.expiresAt.getTime())) {
    throw new AppError('VALIDATION_FAILED', 'expiresAt must be a valid date');
  }
  const wire: WirePayload = {
    key: input.key,
    maxBytes: input.maxBytes,
    contentType: input.contentType,
    expiresAt: input.expiresAt.toISOString(),
    nonce: input.nonce ?? randomBytes(16).toString('hex'),
  };
  const encodedPayload = base64url(JSON.stringify(wire));
  return `${encodedPayload}.${base64url(signPayload(encodedPayload, secret))}`;
}

/**
 * Verify signature and expiry. Does NOT consume the nonce - use {@link consumeSinkToken} on the
 * request path so a token is accepted exactly once.
 */
export function verifySinkToken(
  token: string,
  options: { secret: string; now?: Date },
): SinkTokenPayload {
  assertSecret(options.secret);
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
    throw rejected('malformed');
  }
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.') || dot === token.length - 1) {
    throw rejected('malformed');
  }
  const encodedPayload = token.slice(0, dot);
  const provided = Buffer.from(token.slice(dot + 1), 'base64url');
  const expected = signPayload(encodedPayload, options.secret);
  // Length is not secret (HMAC-SHA256 is always 32 bytes) and timingSafeEqual requires equal lengths.
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    throw rejected('invalid_signature');
  }

  let wire: WirePayload;
  try {
    wire = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as WirePayload;
  } catch {
    throw rejected('malformed');
  }
  if (
    wire === null ||
    typeof wire !== 'object' ||
    typeof wire.key !== 'string' ||
    typeof wire.contentType !== 'string' ||
    typeof wire.nonce !== 'string' ||
    typeof wire.expiresAt !== 'string' ||
    !Number.isSafeInteger(wire.maxBytes) ||
    wire.maxBytes <= 0
  ) {
    throw rejected('malformed');
  }
  const expiresAt = new Date(wire.expiresAt);
  if (Number.isNaN(expiresAt.getTime())) throw rejected('malformed');
  const now = options.now ?? new Date();
  if (expiresAt.getTime() <= now.getTime()) throw rejected('expired');

  return {
    key: wire.key,
    maxBytes: wire.maxBytes,
    contentType: wire.contentType,
    expiresAt,
    nonce: wire.nonce,
  };
}

/** Verify, then burn the nonce. A replay raises `409 CONFLICT` with `details.reason`. */
export async function consumeSinkToken(
  token: string,
  options: { secret: string; nonces: SinkNonceRegistry; now?: Date },
): Promise<SinkTokenPayload> {
  const payload = verifySinkToken(token, { secret: options.secret, now: options.now });
  const fresh = await options.nonces.consume(payload.nonce, payload.expiresAt);
  if (!fresh) throw rejected('nonce_replayed');
  return payload;
}

/**
 * Per-process nonce registry. Suitable for `pnpm dev`, Playwright and tests only - the sink never
 * runs anywhere else (design §7.3).
 */
export function createInMemorySinkNonceRegistry(options: { clock?: () => Date } = {}): {
  consume(nonce: string, expiresAt: Date): Promise<boolean>;
  readonly size: number;
} {
  const clock = options.clock ?? (() => new Date());
  const seen = new Map<string, number>();
  return {
    async consume(nonce: string, expiresAt: Date): Promise<boolean> {
      const nowMs = clock().getTime();
      for (const [candidate, expiry] of seen) {
        if (expiry <= nowMs) seen.delete(candidate);
      }
      if (seen.has(nonce)) return false;
      seen.set(nonce, expiresAt.getTime());
      return true;
    },
    get size(): number {
      return seen.size;
    },
  };
}
