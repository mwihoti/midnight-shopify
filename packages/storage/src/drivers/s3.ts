/**
 * `s3` driver (M2 design §2.2 and §2.3, ADR-0012 decisions 1, 2 and 4): any S3-compatible endpoint,
 * including Cloudflare R2 (ADR-0006) and MinIO.
 *
 * Path-style addressing (`{endpoint}/{bucket}/{key}`), which is what R2's account endpoint and a
 * default MinIO both speak. Four operations, signed by `sigv4.ts`:
 *
 * - `createUploadIntent` → a query-presigned `PUT` the BROWSER uses, so asset bytes never pass
 *   through the Vercel function (ADR-0010's 4.5 MB body limit stops being a constraint).
 * - `head`, `read`, `delete` → header-signed requests the API makes itself.
 *
 * Byte ceiling at the edge: the presign signs `content-length` with the exact declared `sizeBytes`,
 * so the endpoint itself refuses a body of any other length - SigV4 covers every name in
 * `SignedHeaders`, and the server recomputes the signature from the `Content-Length` it actually
 * received. Nothing is stored and no egress is billed (plan §13 caps this project at free tiers).
 * `head()` and `read()` still re-check on the way back in, because the stored size is what `complete`
 * quarantines on (design §3.4 steps 2 and 3) and defence in depth is cheap here.
 *
 * Presigned URLs are credentials. They are returned to one browser and never logged (THREAT_MODEL T17).
 */
import {
  MAX_ASSET_BYTES_DEFAULT,
  UPLOAD_INTENT_TTL_SECONDS_DEFAULT,
  storageError,
} from '../port.js';
import type {
  S3StorageOptions,
  StoragePort,
  StoredObjectHead,
  UploadIntent,
  UploadIntentInput,
} from '../port.js';
import { assertSafeObjectKey } from '../keys.js';
import { UNSIGNED_PAYLOAD, presignUrl, signRequestHeaders } from '../sigv4.js';
import type { SigV4Credentials } from '../sigv4.js';
import { limitReadable } from '../stream.js';

/** SigV4 refuses a presign validity window longer than seven days. */
export const MAX_PRESIGN_SECONDS = 604_800;

/** R2 expects the literal region `auto`. */
export const DEFAULT_S3_REGION = 'auto';

function requireOption(value: string | undefined, variable: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw storageError('not_configured', `${variable} is required by STORAGE_DRIVER=s3`, {
      details: { variable },
    });
  }
  return value.trim();
}

export function createS3Storage(options: S3StorageOptions): StoragePort {
  const endpoint = requireOption(options.endpoint, 'R2_ENDPOINT');
  const bucket = requireOption(options.bucket, 'R2_BUCKET');
  const credentials: SigV4Credentials = {
    accessKeyId: requireOption(options.accessKeyId, 'R2_ACCESS_KEY_ID'),
    secretAccessKey: requireOption(options.secretAccessKey, 'R2_SECRET_ACCESS_KEY'),
    region: options.region ?? DEFAULT_S3_REGION,
    service: 's3',
  };
  const clock = options.clock ?? (() => new Date());
  const maxAssetBytes = options.maxAssetBytes ?? MAX_ASSET_BYTES_DEFAULT;
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== 'function') {
    throw storageError('not_configured', 'no fetch implementation is available for the s3 driver');
  }

  let base: URL;
  try {
    base = new URL(endpoint);
  } catch (cause) {
    throw storageError('not_configured', 'R2_ENDPOINT is not a valid absolute URL', {
      details: { variable: 'R2_ENDPOINT' },
      cause,
    });
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') {
    throw storageError('not_configured', 'R2_ENDPOINT must be an http(s) URL', {
      details: { variable: 'R2_ENDPOINT' },
    });
  }
  const basePath = base.pathname.replace(/\/+$/, '');

  function objectUrl(key: string): URL {
    const url = new URL(base.toString());
    url.pathname = `${basePath}/${bucket}/${key}`;
    url.search = '';
    return url;
  }

  async function send(method: 'GET' | 'HEAD' | 'DELETE', key: string): Promise<Response> {
    const url = objectUrl(key);
    const signed = signRequestHeaders({
      method,
      url,
      credentials,
      date: clock(),
    });
    try {
      return await doFetch(url.toString(), { method, headers: { ...signed.headers } });
    } catch (cause) {
      // Never put the URL (and therefore the key) in the message.
      throw storageError('upstream_failed', `object storage ${method} request failed`, { cause });
    }
  }

  return {
    driver: 's3',
    durable: true,

    async createUploadIntent(input: UploadIntentInput): Promise<UploadIntent> {
      assertSafeObjectKey(input.key);
      const maxBytes = Math.min(input.maxBytes ?? maxAssetBytes, maxAssetBytes);
      if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 0) {
        throw storageError('invalid_options', 'sizeBytes must be a non-negative integer');
      }
      if (input.sizeBytes > maxBytes) {
        throw storageError(
          'object_too_large',
          `declared size exceeds the ${maxBytes} byte ceiling`,
          {
            details: { maxBytes },
          },
        );
      }
      const ttl = Math.min(
        input.expiresInSeconds ?? UPLOAD_INTENT_TTL_SECONDS_DEFAULT,
        MAX_PRESIGN_SECONDS,
      );
      const presigned = presignUrl({
        method: 'PUT',
        url: objectUrl(input.key),
        credentials,
        // Both headers are bound into the signature, so a browser that sends a different type, or a
        // body of any other length, is refused by the endpoint before a byte is stored. The browser
        // never sets `content-length` itself - it is a forbidden header name for `fetch` and is
        // derived from the body - which is exactly why pinning it here is worth doing: the only way
        // to satisfy the signature is to send a body of precisely `sizeBytes` bytes.
        headers: {
          'content-length': String(input.sizeBytes),
          'content-type': input.contentType,
        },
        payloadHash: UNSIGNED_PAYLOAD,
        expiresInSeconds: ttl,
        date: clock(),
      });
      return {
        method: 'PUT',
        url: presigned.url,
        // `content-length` is deliberately absent: `fetch` refuses to set it, and a caller that
        // copied it into a header bag would have it dropped rather than honoured. The browser sends
        // the bytes; the length binding rides in the signature.
        headers: { 'content-type': input.contentType },
        expiresAt: presigned.expiresAt,
        maxBytes,
      };
    },

    async head(key: string): Promise<StoredObjectHead | null> {
      const response = await send('HEAD', assertSafeObjectKey(key));
      if (response.status === 404) return null;
      if (!response.ok) {
        throw storageError('upstream_failed', `object storage HEAD returned ${response.status}`, {
          details: { status: response.status },
        });
      }
      const length = Number(response.headers.get('content-length') ?? Number.NaN);
      if (!Number.isSafeInteger(length) || length < 0) {
        throw storageError('upstream_failed', 'object storage HEAD returned no content-length');
      }
      return {
        sizeBytes: length,
        contentType: response.headers.get('content-type') ?? 'application/octet-stream',
      };
    },

    async read(key: string): Promise<ReadableStream<Uint8Array>> {
      const response = await send('GET', assertSafeObjectKey(key));
      if (response.status === 404) {
        throw storageError('object_not_found', 'stored object does not exist');
      }
      if (!response.ok || response.body === null) {
        throw storageError('upstream_failed', `object storage GET returned ${response.status}`, {
          details: { status: response.status },
        });
      }
      return limitReadable(response.body, maxAssetBytes);
    },

    async delete(key: string): Promise<void> {
      const response = await send('DELETE', assertSafeObjectKey(key));
      // S3 and R2 answer 204 for both an existing and an absent object; 404 is MinIO's answer.
      if (response.ok || response.status === 404) return;
      throw storageError('upstream_failed', `object storage DELETE returned ${response.status}`, {
        details: { status: response.status },
      });
    },
  };
}
