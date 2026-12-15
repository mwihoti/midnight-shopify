/**
 * AWS Signature Version 4, `node:crypto` only (M2 design §2.3, ADR-0012 decision 4).
 *
 * Query presigning for `PUT` (the browser uploads straight to R2) and header signing for
 * `GET` / `HEAD` / `DELETE` (the API reads, heads and deletes). `@aws-sdk/client-s3` is tens of
 * megabytes against ADR-0010's 250 MB bundle limit for four operations, so this is hand-written and
 * therefore security-relevant code we own: it is verified against the published AWS SigV4 test-suite
 * vectors in `sigv4.test.ts` and against MinIO in `s3.integration.test.ts`.
 *
 * Signatures and presigned URLs are credentials. Never log either (THREAT_MODEL T17).
 */
import { createHash, createHmac } from 'node:crypto';

import { storageError } from './port.js';

export const SIGV4_ALGORITHM = 'AWS4-HMAC-SHA256';
export const SIGV4_REQUEST_SUFFIX = 'aws4_request';
/** Payload hash used for presigned uploads, where the body is not known at signing time. */
export const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';
/** Hex SHA-256 of the empty string; the default payload hash for GET/HEAD/DELETE. */
export const EMPTY_PAYLOAD_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export interface SigV4Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** R2 expects `auto`; MinIO and S3 use a real region. */
  readonly region: string;
  /** `s3` in production; the AWS test suite uses `service`. */
  readonly service: string;
}

export interface SignRequestInput {
  readonly method: string;
  readonly url: string | URL;
  readonly credentials: SigV4Credentials;
  /** Extra headers to sign. `host` is derived from the URL when absent. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Hex SHA-256 of the body, or {@link UNSIGNED_PAYLOAD}. Defaults to the empty-body hash. */
  readonly payloadHash?: string;
  /** Signing instant; defaults to now. */
  readonly date?: Date;
}

export interface PresignInput extends SignRequestInput {
  readonly expiresInSeconds: number;
}

/** Everything the signature was computed from, so a vector test can pin the intermediate steps. */
export interface SignatureParts {
  readonly canonicalRequest: string;
  readonly stringToSign: string;
  readonly signature: string;
  readonly signedHeaders: string;
  readonly credentialScope: string;
  readonly amzDate: string;
  readonly dateStamp: string;
}

export interface SignedRequestHeaders extends SignatureParts {
  /** Lowercase header names, ready to pass to `fetch`. Includes `authorization`. */
  readonly headers: Readonly<Record<string, string>>;
}

export interface PresignedUrl extends SignatureParts {
  readonly url: string;
  readonly expiresAt: Date;
}

/** RFC 3986 encoding: `encodeURIComponent` plus the four characters it leaves alone. */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Canonical URI. Each path segment is RFC 3986 encoded and `/` separators are kept. The path is NOT
 * normalised: for `s3` the key is the path and `a/../b` is a legitimate (if odd) key, so collapsing
 * it would sign a different object than the one requested.
 */
export function canonicalUri(pathname: string): string {
  if (pathname === '' || pathname === '/') return '/';
  return pathname
    .split('/')
    .map((segment) => encodeRfc3986(decodeURIComponent(segment)))
    .join('/');
}

/** Canonical query string: every key and value encoded, sorted by key then value. */
export function canonicalQuery(params: Iterable<readonly [string, string]>): string {
  const encoded = [...params].map(
    ([key, value]) => [encodeRfc3986(key), encodeRfc3986(value)] as const,
  );
  encoded.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
  return encoded.map(([key, value]) => `${key}=${value}`).join('&');
}

function canonicalHeaders(headers: Readonly<Record<string, string>>): {
  canonical: string;
  signedHeaders: string;
} {
  const normalized = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase().trim(), `${value}`.trim().replace(/\s+/g, ' ')])
    .sort((a, b) => ((a[0] as string) < (b[0] as string) ? -1 : 1));
  return {
    canonical: normalized.map(([name, value]) => `${name}:${value}\n`).join(''),
    signedHeaders: normalized.map(([name]) => name).join(';'),
  };
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: Uint8Array | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/** `AWS4<secret>` → date → region → service → `aws4_request`. */
export function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string,
): Buffer {
  const dateKey = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, service);
  return hmac(serviceKey, SIGV4_REQUEST_SUFFIX);
}

/** `20150830T123600Z` and `20150830`. */
export function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function toUrl(url: string | URL): URL {
  try {
    return url instanceof URL ? new URL(url.toString()) : new URL(url);
  } catch (cause) {
    throw storageError('invalid_options', 'storage endpoint is not a valid absolute URL', {
      cause,
    });
  }
}

function assertCredentials(credentials: SigV4Credentials): void {
  for (const field of ['accessKeyId', 'secretAccessKey', 'region', 'service'] as const) {
    if (typeof credentials[field] !== 'string' || credentials[field].length === 0) {
      throw storageError(
        'not_configured',
        `SigV4 credentials are incomplete: ${field} is missing`,
        {
          details: { field },
        },
      );
    }
  }
}

function buildSignature(input: {
  method: string;
  url: URL;
  extraQuery: readonly (readonly [string, string])[];
  headers: Readonly<Record<string, string>>;
  payloadHash: string;
  credentials: SigV4Credentials;
  date: Date;
}): SignatureParts {
  const { amzDate, dateStamp } = formatAmzDate(input.date);
  const { canonical, signedHeaders } = canonicalHeaders(input.headers);
  const credentialScope = `${dateStamp}/${input.credentials.region}/${input.credentials.service}/${SIGV4_REQUEST_SUFFIX}`;
  const query = canonicalQuery([
    ...[...input.url.searchParams.entries()].map(([k, v]) => [k, v] as const),
    ...input.extraQuery,
  ]);
  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri(input.url.pathname),
    query,
    canonical,
    signedHeaders,
    input.payloadHash,
  ].join('\n');
  const stringToSign = [
    SIGV4_ALGORITHM,
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');
  const signature = createHmac(
    'sha256',
    deriveSigningKey(
      input.credentials.secretAccessKey,
      dateStamp,
      input.credentials.region,
      input.credentials.service,
    ),
  )
    .update(stringToSign, 'utf8')
    .digest('hex');
  return {
    canonicalRequest,
    stringToSign,
    signature,
    signedHeaders,
    credentialScope,
    amzDate,
    dateStamp,
  };
}

/**
 * Header signing, for the operations the API performs itself (`GET`, `HEAD`, `DELETE`). Returns the
 * headers to send, including `authorization`; `x-amz-content-sha256` is added for the `s3` service,
 * which requires it.
 */
export function signRequestHeaders(input: SignRequestInput): SignedRequestHeaders {
  assertCredentials(input.credentials);
  const url = toUrl(input.url);
  const date = input.date ?? new Date();
  const { amzDate } = formatAmzDate(date);
  const payloadHash = input.payloadHash ?? EMPTY_PAYLOAD_SHA256;

  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    headers[name.toLowerCase()] = value;
  }
  headers['host'] = headers['host'] ?? url.host;
  headers['x-amz-date'] = amzDate;
  if (input.credentials.service === 's3') {
    headers['x-amz-content-sha256'] = payloadHash;
  }

  const parts = buildSignature({
    method: input.method,
    url,
    extraQuery: [],
    headers,
    payloadHash,
    credentials: input.credentials,
    date,
  });

  return {
    ...parts,
    headers: {
      ...headers,
      authorization:
        `${SIGV4_ALGORITHM} Credential=${input.credentials.accessKeyId}/${parts.credentialScope}, ` +
        `SignedHeaders=${parts.signedHeaders}, Signature=${parts.signature}`,
    },
  };
}

/**
 * Query presigning, for the browser's direct `PUT`. The returned URL is a bearer credential for one
 * object and one method until `expiresAt`: never log it and never persist it.
 */
export function presignUrl(input: PresignInput): PresignedUrl {
  assertCredentials(input.credentials);
  if (!Number.isSafeInteger(input.expiresInSeconds) || input.expiresInSeconds <= 0) {
    throw storageError('invalid_options', 'expiresInSeconds must be a positive integer');
  }
  const url = toUrl(input.url);
  const date = input.date ?? new Date();
  const { amzDate, dateStamp } = formatAmzDate(date);
  const payloadHash = input.payloadHash ?? UNSIGNED_PAYLOAD;

  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    headers[name.toLowerCase()] = value;
  }
  headers['host'] = headers['host'] ?? url.host;
  const { signedHeaders } = canonicalHeaders(headers);

  const credentialScope = `${dateStamp}/${input.credentials.region}/${input.credentials.service}/${SIGV4_REQUEST_SUFFIX}`;
  const extraQuery: readonly (readonly [string, string])[] = [
    ['X-Amz-Algorithm', SIGV4_ALGORITHM],
    ['X-Amz-Credential', `${input.credentials.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(input.expiresInSeconds)],
    ['X-Amz-SignedHeaders', signedHeaders],
  ];

  const parts = buildSignature({
    method: input.method,
    url,
    extraQuery,
    headers,
    payloadHash,
    credentials: input.credentials,
    date,
  });

  const signed = new URL(url.toString());
  for (const [key, value] of extraQuery) signed.searchParams.set(key, value);
  signed.searchParams.set('X-Amz-Signature', parts.signature);

  return {
    ...parts,
    url: signed.toString(),
    expiresAt: new Date(date.getTime() + input.expiresInSeconds * 1000),
  };
}
