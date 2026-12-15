/**
 * Object storage port (M2 design §2.1, ADR-0012 decisions 1, 2 and 6).
 *
 * Asset bytes are reached only through this interface. No other package may import an S3 client or
 * construct an object URL.
 *
 * Design rules carried by these types:
 * - **No download address, by construction.** `StoragePort` has no public-URL or signed-URL getter.
 *   The signed-download method arrives in M4 *beside* the entitlement check that guards it, so no M2
 *   code path can hand anyone an address for an object.
 * - `read()` returns a stream. The caller hashes and sniffs; the port never interprets bytes.
 * - Byte ceilings are enforced by the driver, not only by the caller: `createUploadIntent` clamps
 *   `maxBytes` to the driver's configured ceiling and `read()` aborts a stream that exceeds it.
 * - Object keys and presigned URLs are sensitive (THREAT_MODEL T17). They never appear in an error
 *   message or in `details`.
 * - Options are a plain object defined in THIS package; `apps/api` maps env to them. The package
 *   deliberately does not import `@veilcommerce/config`.
 */
import { AppError } from '@veilcommerce/shared';

import type { NonDurableStorageMarker } from './labels.js';
import type { SinkNonceRegistry } from './sink-token.js';

export type StorageDriverId = 'memory' | 'fs' | 's3';

/** `MAX_ASSET_BYTES` default: 50 MiB (design §3.5). */
export const MAX_ASSET_BYTES_DEFAULT = 52_428_800;
/** `MAX_SINK_UPLOAD_BYTES` default: 1 MiB, the ADR-0010 bridge limit (design §3.5). */
export const MAX_SINK_UPLOAD_BYTES_DEFAULT = 1_048_576;
/** How long an upload intent stays usable unless the caller asks for less. */
export const UPLOAD_INTENT_TTL_SECONDS_DEFAULT = 900;

/** What the server asks for when it issues an upload intent. Every field is server-derived. */
export interface UploadIntentInput {
  /** Key from `buildAssetObjectKey`; never a client-supplied string. */
  readonly key: string;
  /** Declared content type, already validated against the allowlist. */
  readonly contentType: string;
  /**
   * Size the client declared. Never trusted as a statement about the bytes, but under the `s3`
   * driver it is BINDING: it is signed as `content-length`, so the endpoint refuses a body of any
   * other length. The non-durable drivers only check it against `maxBytes`, and their sink enforces
   * `maxBytes` against the streamed length. Either way the stored object is re-measured by
   * `complete`.
   */
  readonly sizeBytes: number;
  /** Ceiling for this upload. Clamped down to the driver's configured maximum, never up. */
  readonly maxBytes?: number;
  /** Intent lifetime; defaults to {@link UPLOAD_INTENT_TTL_SECONDS_DEFAULT}. */
  readonly expiresInSeconds?: number;
}

export interface UploadIntent {
  readonly method: 'PUT';
  /** Absolute URL the browser PUTs the bytes to. Single use, expires. Sensitive: never log it. */
  readonly url: string;
  /**
   * Headers the browser MUST send verbatim (at least `content-type`). It never carries
   * `content-length`: that is a forbidden header name for `fetch`, which derives it from the body.
   * Under `s3` the declared length is nonetheless part of the signature, so the browser supplies it
   * implicitly and a body of any other size is refused by the endpoint.
   */
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: Date;
  /** Hard byte ceiling the driver itself enforces. */
  readonly maxBytes: number;
}

export interface StoredObjectHead {
  readonly sizeBytes: number;
  readonly contentType: string;
}

export interface StoragePort {
  readonly driver: StorageDriverId;
  /** True only for drivers whose bytes survive a process restart. */
  readonly durable: boolean;
  createUploadIntent(input: UploadIntentInput): Promise<UploadIntent>;
  head(key: string): Promise<StoredObjectHead | null>;
  /** Streams stored bytes so `complete` can hash and sniff. Never exposed to a client. */
  read(key: string): Promise<ReadableStream<Uint8Array>>;
  delete(key: string): Promise<void>;
}

/**
 * The `memory` and `fs` ports. They additionally accept the bytes themselves, because their intents
 * point at the API's own `PUT /v1/uploads/:token` sink (design §7.3) instead of at object storage.
 */
export interface NonDurableStoragePort extends StoragePort, NonDurableStorageMarker {
  readonly driver: 'memory' | 'fs';
  readonly durable: false;
  /**
   * Development sink: verify the token, burn its nonce, enforce the token's `maxBytes` against the
   * streamed length and store the bytes. Rejects a second PUT for the same nonce.
   */
  acceptSinkUpload(token: string, body: SinkUploadBody): Promise<StoredObjectHead>;
}

/** Everything a Fastify raw body can be handed to the sink as. */
export type SinkUploadBody = Uint8Array | AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>;

/** Narrow a port to its sink-accepting form. False for `s3`, where the browser PUTs to R2 directly. */
export function isNonDurableStoragePort(port: StoragePort): port is NonDurableStoragePort {
  return (
    port.durable === false && typeof (port as NonDurableStoragePort).acceptSinkUpload === 'function'
  );
}

/** Options shared by every driver. */
export interface StorageOptionsCommon {
  /**
   * `APP_ENV` as the caller resolved it. `memory` and `fs` are refused unless it is `local` or
   * `test` (design §2.4).
   */
  readonly appEnv: string;
  /** `MAX_ASSET_BYTES`; defaults to {@link MAX_ASSET_BYTES_DEFAULT}. */
  readonly maxAssetBytes?: number;
  /** Injected for tests. */
  readonly clock?: () => Date;
}

/** The API's own upload sink, used by the two non-durable drivers. */
export interface SinkOptions {
  /**
   * Absolute base URL of `PUT /v1/uploads/:token`, without a trailing slash, e.g.
   * `http://127.0.0.1:3000/api/v1/uploads`. The token is appended as one more path segment, so the
   * package stays ignorant of the API's route layout.
   */
  readonly baseUrl: string;
  /** `STORAGE_SINK_SECRET`; at least 32 characters. Secret: never log it. */
  readonly secret: string;
  /** `MAX_SINK_UPLOAD_BYTES`; defaults to {@link MAX_SINK_UPLOAD_BYTES_DEFAULT}. */
  readonly maxUploadBytes?: number;
  /** Defaults to a per-process registry (`createInMemorySinkNonceRegistry`). */
  readonly nonces?: SinkNonceRegistry;
}

export interface MemoryStorageOptions extends StorageOptionsCommon {
  readonly driver: 'memory';
  readonly sink: SinkOptions;
}

export interface FsStorageOptions extends StorageOptionsCommon {
  readonly driver: 'fs';
  /** `STORAGE_FS_ROOT`, e.g. `.veilcommerce/assets`. Created on demand. */
  readonly root: string;
  readonly sink: SinkOptions;
}

export interface S3StorageOptions extends StorageOptionsCommon {
  readonly driver: 's3';
  /** `R2_ENDPOINT`, e.g. `https://<account>.r2.cloudflarestorage.com`. Path-style addressing. */
  readonly endpoint: string;
  /** `R2_BUCKET`. */
  readonly bucket: string;
  /** `R2_ACCESS_KEY_ID`. */
  readonly accessKeyId: string;
  /** `R2_SECRET_ACCESS_KEY`. Secret: never log it. */
  readonly secretAccessKey: string;
  /** `R2_REGION`; R2 expects `auto`. */
  readonly region?: string;
  /** Injected for tests; defaults to the global `fetch`. */
  readonly fetchImpl?: typeof fetch;
}

export type StorageOptions = MemoryStorageOptions | FsStorageOptions | S3StorageOptions;

// ---------------------------------------------------------------------------
// Errors
//
// The package raises `AppError` from `@veilcommerce/shared` so the API's existing error handler maps
// it without a translation layer (no new error codes: design §7.5). `details.storage` carries a
// machine-readable reason. Neither the message nor `details` ever carries an object key, a presigned
// URL or a sink token.
// ---------------------------------------------------------------------------

export const STORAGE_ERROR_REASONS = [
  'invalid_options',
  'driver_not_allowed',
  'not_configured',
  'invalid_key',
  'object_not_found',
  'object_too_large',
  'upstream_failed',
] as const;

export type StorageErrorReason = (typeof STORAGE_ERROR_REASONS)[number];

const STORAGE_ERROR_CODES = {
  invalid_options: 'VALIDATION_FAILED',
  driver_not_allowed: 'FORBIDDEN',
  not_configured: 'UPSTREAM_UNAVAILABLE',
  invalid_key: 'VALIDATION_FAILED',
  object_not_found: 'NOT_FOUND',
  object_too_large: 'PAYLOAD_TOO_LARGE',
  upstream_failed: 'UPSTREAM_UNAVAILABLE',
} as const satisfies Record<StorageErrorReason, Parameters<typeof AppError.of>[0]>;

/** Build the one error shape this package throws. */
export function storageError(
  reason: StorageErrorReason,
  message: string,
  options: { details?: Record<string, unknown>; cause?: unknown } = {},
): AppError {
  return new AppError(STORAGE_ERROR_CODES[reason], message, {
    details: { ...options.details, storage: reason },
    cause: options.cause,
  });
}

/** True for an error this package raised; optionally narrowed to one reason. */
export function isStorageError(error: unknown, reason?: StorageErrorReason): error is AppError {
  if (!(error instanceof Error) || error.name !== 'AppError') return false;
  const details = (error as AppError).details;
  const actual = details?.['storage'];
  if (typeof actual !== 'string') return false;
  return reason === undefined ? true : actual === reason;
}
