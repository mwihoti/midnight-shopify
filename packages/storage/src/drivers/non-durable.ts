/**
 * Shared body of the two non-durable drivers (`memory`, `fs`) - M2 design §2.2 and §7.3.
 *
 * Both hand the browser a URL pointing at the API's own `PUT /v1/uploads/:token` sink instead of at
 * object storage, so the browser code is identical to the `s3` path. The only difference between
 * them is where the bytes land, which is the {@link ByteStore} this module is parameterised by.
 *
 * Both are DEVELOPMENT AFFORDANCES: `createStorage` refuses them outside APP_ENV=local/test and the
 * port carries {@link NON_DURABLE_STORAGE_LABEL}.
 */
import { assertSafeObjectKey } from '../keys.js';
import { NON_DURABLE_STORAGE_LABEL } from '../labels.js';
import {
  MAX_ASSET_BYTES_DEFAULT,
  MAX_SINK_UPLOAD_BYTES_DEFAULT,
  UPLOAD_INTENT_TTL_SECONDS_DEFAULT,
  storageError,
} from '../port.js';
import type {
  FsStorageOptions,
  MemoryStorageOptions,
  NonDurableStoragePort,
  SinkUploadBody,
  StoredObjectHead,
  UploadIntent,
  UploadIntentInput,
} from '../port.js';
import {
  SINK_SECRET_MIN_LENGTH,
  consumeSinkToken,
  createInMemorySinkNonceRegistry,
  mintSinkToken,
} from '../sink-token.js';
import { collectWithLimit, limitReadable } from '../stream.js';

/** The storage-shaped half of a non-durable driver. */
export interface ByteStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  head(key: string): Promise<StoredObjectHead | null>;
  open(key: string): Promise<ReadableStream<Uint8Array>>;
  remove(key: string): Promise<void>;
}

export function createNonDurableStorage(
  driver: 'memory' | 'fs',
  store: ByteStore,
  options: MemoryStorageOptions | FsStorageOptions,
): NonDurableStoragePort {
  const clock = options.clock ?? (() => new Date());
  const maxAssetBytes = options.maxAssetBytes ?? MAX_ASSET_BYTES_DEFAULT;
  const sinkMaxBytes = Math.min(
    options.sink.maxUploadBytes ?? MAX_SINK_UPLOAD_BYTES_DEFAULT,
    maxAssetBytes,
  );
  const secret = options.sink.secret;
  if (typeof secret !== 'string' || secret.length < SINK_SECRET_MIN_LENGTH) {
    throw storageError(
      'not_configured',
      `STORAGE_SINK_SECRET is required by STORAGE_DRIVER=${driver} and must be at least ${SINK_SECRET_MIN_LENGTH} characters`,
      { details: { variable: 'STORAGE_SINK_SECRET' } },
    );
  }
  const baseUrl = `${options.sink.baseUrl}`.replace(/\/+$/, '');
  if (baseUrl.length === 0 || !/^https?:\/\//.test(baseUrl)) {
    throw storageError(
      'not_configured',
      `the ${driver} driver needs an absolute http(s) base URL for the upload sink`,
      { details: { field: 'sink.baseUrl' } },
    );
  }
  const nonces = options.sink.nonces ?? createInMemorySinkNonceRegistry({ clock });

  return {
    driver,
    durable: false,
    nonDurableLabel: NON_DURABLE_STORAGE_LABEL,

    async createUploadIntent(input: UploadIntentInput): Promise<UploadIntent> {
      assertSafeObjectKey(input.key);
      // The ceiling can only be clamped DOWN by a caller, never raised.
      const maxBytes = Math.min(input.maxBytes ?? sinkMaxBytes, sinkMaxBytes);
      if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 0) {
        throw storageError('invalid_options', 'sizeBytes must be a non-negative integer');
      }
      if (input.sizeBytes > maxBytes) {
        throw storageError(
          'object_too_large',
          `declared size exceeds the ${maxBytes} byte ceiling of the ${driver} upload sink`,
          { details: { maxBytes } },
        );
      }
      const ttl = input.expiresInSeconds ?? UPLOAD_INTENT_TTL_SECONDS_DEFAULT;
      if (!Number.isSafeInteger(ttl) || ttl <= 0) {
        throw storageError('invalid_options', 'expiresInSeconds must be a positive integer');
      }
      const expiresAt = new Date(clock().getTime() + ttl * 1000);
      const token = mintSinkToken(
        { key: input.key, maxBytes, contentType: input.contentType, expiresAt },
        secret,
      );
      return {
        method: 'PUT',
        url: `${baseUrl}/${token}`,
        headers: { 'content-type': input.contentType },
        expiresAt,
        maxBytes,
      };
    },

    async acceptSinkUpload(token: string, body: SinkUploadBody): Promise<StoredObjectHead> {
      const payload = await consumeSinkToken(token, { secret, nonces, now: clock() });
      assertSafeObjectKey(payload.key);
      const bytes = await collectWithLimit(body, payload.maxBytes);
      await store.put(payload.key, bytes, payload.contentType);
      return { sizeBytes: bytes.byteLength, contentType: payload.contentType };
    },

    async head(key: string): Promise<StoredObjectHead | null> {
      return store.head(assertSafeObjectKey(key));
    },

    async read(key: string): Promise<ReadableStream<Uint8Array>> {
      const stream = await store.open(assertSafeObjectKey(key));
      return limitReadable(stream, maxAssetBytes);
    },

    async delete(key: string): Promise<void> {
      await store.remove(assertSafeObjectKey(key));
    },
  };
}
