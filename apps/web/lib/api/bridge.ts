/**
 * Pure request/response conversion for the API bridge (M1 design §1, §5.1; ADR-0010).
 *
 * `app/api/[[...path]]/route.ts` hosts the Fastify instance from `@veilcommerce/api` inside a
 * Next.js route handler. Every `/api/*` Web `Request` becomes an `app.inject()` call and the
 * light-my-request reply becomes a Web `Response`. The functions here do that translation and
 * nothing else: no I/O, no env, no Fastify import, so they are unit tested with plain objects.
 *
 * Rules implemented here (all from the design):
 *
 * - the `/api` prefix is stripped (`/api/v1/meta` -> `/v1/meta`, `/api` -> `/`), the query string
 *   is kept verbatim;
 * - hop-by-hop request headers that the Node HTTP layer owns are dropped (light-my-request
 *   recomputes them from the payload), as is every `x-veil-*` header: those are reserved for
 *   internal use and must never arrive from the public edge (none exist in M1; pre-emptive);
 * - a payload is passed only for methods that carry a body (not GET/HEAD/OPTIONS);
 * - the client IP is forwarded as `remoteAddress` when the forwarding headers are trustworthy:
 *   on Vercel (the platform sets `x-forwarded-for` / `x-real-ip` itself) or when the API env's
 *   `TRUST_PROXY` names a proxy (THREAT_MODEL T16/T19). Otherwise the caller gets `undefined`
 *   and light-my-request's default peer (`127.0.0.1`) is what Fastify sees, which means every
 *   client shares one rate-limit bucket: a self-hosted deployment behind a proxy MUST set
 *   `TRUST_PROXY`;
 * - `GET`/`HEAD /api/health` is answered here without the Fastify instance (liveness must not
 *   depend on Postgres: with Neon scale-to-zero the first probe after a suspend would be a 503);
 * - a request whose `content-length` exceeds Fastify's `bodyLimit` is refused with 413 before its
 *   body is read;
 * - `set-cookie` is appended to the `Response` once per value so several cookies survive;
 * - `HEAD` and null-body statuses (204, 304, ...) produce a body-less `Response`.
 */
import { randomUUID } from 'node:crypto';

export type HeaderRecord = Record<string, string>;

/** The methods the route handler exports; nothing else reaches the bridge. */
export type BridgeMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';

/** What `route.ts` hands to `app.inject()`; structurally compatible with light-my-request. */
export interface BridgeInjectOptions {
  method: BridgeMethod;
  url: string;
  headers: HeaderRecord;
  remoteAddress?: string;
  payload?: Buffer;
}

/** The subset of a light-my-request `Response` that `toResponse` needs. */
export interface BridgeInjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | number | undefined>;
  rawPayload: Buffer | Uint8Array;
}

export const API_PREFIX = '/api';

/** Methods without a request body; a payload is never passed for them. */
export const BODYLESS_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Request headers the Node HTTP layer owns or that are hop-by-hop (RFC 9110 §7.6.1). */
export const DROPPED_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  'connection',
  'content-length',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Hop-by-hop response headers that make no sense once the reply is re-emitted by Next. */
export const DROPPED_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
]);

/** Reserved internal header prefix; stripped from every inbound request. */
export const INTERNAL_HEADER_PREFIX = 'x-veil-';

/** Statuses for which the Fetch `Response` constructor refuses a body. */
export const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

/** Same rule as the API's `genReqId`: reuse a well-formed upstream id, otherwise mint one. */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/** `/api/v1/meta?x=1` -> `/v1/meta?x=1`; `/api` and `/api/` -> `/`. */
export function toFastifyUrl(requestUrl: string): string {
  const url = new URL(requestUrl);
  const path = url.pathname.replace(/^\/api(?=\/|$)/, '') || '/';
  return `${path}${url.search}`;
}

export function isDroppedRequestHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return DROPPED_REQUEST_HEADERS.has(lower) || lower.startsWith(INTERNAL_HEADER_PREFIX);
}

/** Copy the forwardable request headers into a plain lower-cased record. */
export function forwardableHeaders(headers: Headers): HeaderRecord {
  const out: HeaderRecord = {};
  headers.forEach((value, key) => {
    if (!isDroppedRequestHeader(key)) out[key.toLowerCase()] = value;
  });
  return out;
}

/** The API env's `TRUST_PROXY` (`loadApiEnv`): `false`, `true` or a list of IPs / CIDRs. */
export type TrustProxySetting = boolean | readonly string[];

export interface TrustedIpOptions {
  /** `process.env.VERCEL === '1'`: the platform headers are trustworthy unconditionally. */
  onVercel: boolean;
  /**
   * `app.env.TRUST_PROXY` of the built API instance. `true` or a non-empty list means the
   * deployment sits behind a proxy that rewrites `x-forwarded-for`, so its first entry is the
   * client. Absent or `false` (the default) means the header may come from anyone and is ignored.
   */
  trustProxy?: TrustProxySetting | undefined;
}

/** Whether a `TRUST_PROXY` value names at least one trusted hop. */
export function trustsForwardedFor(trustProxy: TrustProxySetting | undefined): boolean {
  if (trustProxy === true) return true;
  return Array.isArray(trustProxy) && trustProxy.length > 0;
}

/**
 * Client IP to pass as `remoteAddress`, or `undefined` when the forwarding headers cannot be
 * trusted (THREAT_MODEL T16/T19). On Vercel the platform overwrites `x-forwarded-for` (first entry
 * is the client) and sets `x-real-ip`; elsewhere the first `x-forwarded-for` entry is used only
 * when `TRUST_PROXY` says a proxy sets it (`x-real-ip` is Vercel-specific and not consulted
 * there). Without a trusted source every request is keyed by light-my-request's default peer, so
 * all clients would share one rate-limit bucket: self-hosted deployments must set `TRUST_PROXY`.
 */
export function trustedClientIp(headers: Headers, options: TrustedIpOptions): string | undefined {
  const trustForwarded = options.onVercel || trustsForwardedFor(options.trustProxy);
  if (!trustForwarded) return undefined;
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  if (!options.onVercel) return undefined;
  const real = headers.get('x-real-ip')?.trim();
  return real ? real : undefined;
}

// ---------------------------------------------------------------------------
// Answers the bridge gives without the Fastify instance
// ---------------------------------------------------------------------------

/**
 * Fastify's `bodyLimit` in `apps/api/src/server.ts` (`1024 * 1024`). Duplicated on purpose: the
 * value is not exported by the API and the bridge must refuse a declared oversize body BEFORE
 * reading it into memory. Keep the two in sync.
 */
export const MAX_BODY_BYTES = 1024 * 1024;

/**
 * The declared body size when `content-length` is present and well-formed, else `undefined`.
 * A missing or malformed header leaves the decision to Fastify (it enforces the limit on the
 * actual bytes once the body has been read).
 */
export function declaredContentLength(headers: Headers): number | undefined {
  const raw = headers.get('content-length')?.trim();
  if (raw === undefined || raw === '' || !/^\d{1,16}$/.test(raw)) return undefined;
  return Number(raw);
}

/** True when the request declares a body larger than Fastify would accept. */
export function exceedsBodyLimit(headers: Headers, limit: number = MAX_BODY_BYTES): boolean {
  const declared = declaredContentLength(headers);
  return declared !== undefined && declared > limit;
}

/** Body of the 413 the bridge answers with for a declared oversize body (API envelope shape). */
export function payloadTooLargeBody(
  requestId: string,
  limit: number = MAX_BODY_BYTES,
): { error: { code: 'PAYLOAD_TOO_LARGE'; message: string; requestId: string } } {
  return {
    error: {
      code: 'PAYLOAD_TOO_LARGE',
      message: `Request body exceeds the ${limit} byte limit`,
      requestId,
    },
  };
}

/** Path (after the `/api` prefix is stripped) that the bridge answers statically. */
export const HEALTH_PATH = '/health';

/** `GET` / `HEAD` on `/api/health`, with or without a query string. */
export function isStaticHealthRequest(method: string, requestUrl: string): boolean {
  const upper = method.toUpperCase();
  if (upper !== 'GET' && upper !== 'HEAD') return false;
  return new URL(requestUrl).pathname.replace(/^\/api(?=\/|$)/, '') === HEALTH_PATH;
}

/**
 * Liveness body for the static `/api/health` answer. Deliberately NOT the Fastify route's body
 * (`version`, `uptimeSeconds` need the instance): `hosted` says which layer answered, so a probe
 * can tell the function is alive even while the API instance (and Postgres) is not. Readiness
 * (`/api/ready`) always goes through Fastify.
 */
export function staticHealthBody(): { status: 'ok'; service: 'api'; hosted: 'vercel-function' } {
  return { status: 'ok', service: 'api', hosted: 'vercel-function' };
}

/** The `Response` for a static health request (`HEAD` gets the headers only). */
export function staticHealthResponse(method: string, requestId: string): Response {
  const headers = {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'x-request-id': requestId,
  };
  if (method.toUpperCase() === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(JSON.stringify(staticHealthBody()), { status: 200, headers });
}

export interface ToInjectOptionsInput {
  /** The request body, already read by the caller (route handlers must await it). */
  bodyBuffer: Buffer | undefined;
  /** Result of `trustedClientIp`; `undefined` leaves `remoteAddress` to Fastify. */
  trustedIp: string | undefined;
}

/** Translate a Web `Request` into `app.inject()` options. Pure: the body is passed in. */
export function toInjectOptions(
  request: Request,
  input: ToInjectOptionsInput,
): BridgeInjectOptions {
  // Only the methods exported by route.ts are ever dispatched here, hence the narrowing cast.
  const method = request.method.toUpperCase() as BridgeMethod;
  const options: BridgeInjectOptions = {
    method,
    url: toFastifyUrl(request.url),
    headers: forwardableHeaders(request.headers),
  };
  if (input.trustedIp !== undefined) options.remoteAddress = input.trustedIp;
  if (!BODYLESS_METHODS.has(method) && input.bodyBuffer !== undefined) {
    options.payload = input.bodyBuffer;
  }
  return options;
}

export interface ToResponseOptions {
  /** The original request method; `HEAD` replies never carry a body. */
  method?: string | undefined;
}

/**
 * Translate a light-my-request reply into a Web `Response`. Every `set-cookie` value is appended
 * separately (a joined string would merge cookies into one invalid header).
 */
export function toResponse(
  injectResponse: BridgeInjectResponse,
  options: ToResponseOptions = {},
): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(injectResponse.headers)) {
    if (value === undefined || DROPPED_RESPONSE_HEADERS.has(key.toLowerCase())) continue;
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(key, entry);
    } else {
      headers.append(key, String(value));
    }
  }

  const isHead = options.method?.toUpperCase() === 'HEAD';
  const body =
    isHead || NULL_BODY_STATUSES.has(injectResponse.statusCode)
      ? null
      : new Uint8Array(injectResponse.rawPayload);

  return new Response(body, { status: injectResponse.statusCode, headers });
}

/** Request id for envelopes the bridge emits itself (the API never saw the request). */
export function requestIdFor(headers: Headers): string {
  const incoming = headers.get('x-request-id');
  return incoming !== null && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
}

/** Body of the 503 the bridge answers with when the API instance cannot be built. */
export function upstreamUnavailableBody(requestId: string): {
  error: { code: 'UPSTREAM_UNAVAILABLE'; message: string; requestId: string };
} {
  return { error: { code: 'UPSTREAM_UNAVAILABLE', message: 'API unavailable', requestId } };
}

/**
 * Error text safe for the server log: credentials inside URLs (`postgres://user:pass@host`) are
 * replaced so a connection failure never prints `DATABASE_URL`. Env values are otherwise never
 * logged by the bridge at all.
 */
export function redactErrorMessage(error: unknown): string {
  const text =
    error instanceof Error ? `${error.name}: ${error.message}` : 'non-Error value was thrown';
  return text.replace(/(\w+:\/\/)[^\s/@]+@/g, '$1***@');
}
