/**
 * In-process API calls for server components and server actions (M1 design §1, §5.1).
 *
 * SERVER-ONLY. This module reaches `next/headers` and the cached Fastify instance (Postgres pool
 * included); it must never be imported from a client component. The `server-only` marker package
 * is not a dependency of this workspace, so the guard below throws at import time if the module
 * ever ends up in a browser bundle, and the header says so for reviewers.
 *
 * `apiCall(path, init)` injects into the same instance the public bridge uses (ADR-0010: never an
 * HTTP round trip to our own deployment URL, which preview deployments put behind Vercel
 * Authentication). Per call it:
 *
 * - forwards the incoming request's `cookie` header (read through `headers()`), so the API
 *   resolves the caller's session exactly as it would for a browser request;
 * - forwards the browser's `origin` and `sec-fetch-site` headers when present, so the CSRF guard
 *   (`plugins/csrf.ts`) judges the real browser request (a server action always arrives
 *   same-origin, so the UI is unaffected; a forged cross-site post is refused as it should be).
 *   Only when neither header exists (server-to-server callers, tests) is `origin` set to the
 *   API's own `APP_BASE_URL`, which is what a same-origin form post would have carried;
 * - sets `content-type: application/json` when a body is given and serialises it;
 * - passes the client IP as `remoteAddress` using the same rule as the public bridge
 *   (`trustedClientIp`: platform headers on Vercel, first `x-forwarded-for` entry when the API
 *   env's `TRUST_PROXY` names a proxy, nothing otherwise). Without it every in-process call would
 *   be keyed by light-my-request's default peer `127.0.0.1`, and all visitors of one instance
 *   would share a single rate-limit bucket (120/min overall, 10/min for login and register): a
 *   handful of anonymous `/dashboard` hits or ten wrong passwords would lock everyone out. The
 *   `x-forwarded-for` header itself is NOT forwarded; the address is the only thing that crosses.
 *
 * `applySetCookies(setCookies)` copies the reply's `Set-Cookie` headers into Next's response
 * through `cookies().set(...)`; only server actions and route handlers may call it (Next refuses
 * cookie writes during server component rendering). `parseSetCookie` is pure and unit tested with
 * the exact strings `@fastify/cookie` emits.
 */
import { cookies, headers } from 'next/headers';

import { trustedClientIp } from './bridge';
import { getApi } from './instance';

if (typeof window !== 'undefined') {
  throw new Error('lib/api/server.ts is server-only and must not be imported by client code');
}

/** The `error` member of the API envelope `{ error: { code, message, requestId, details? } }`. */
export interface ApiErrorBody {
  code: string;
  message: string;
  requestId: string;
  details?: Record<string, unknown> | undefined;
}

export type ApiResult<T> =
  | { ok: true; status: number; data: T; setCookies: string[] }
  | { ok: false; status: number; error: ApiErrorBody; setCookies: string[] };

export interface ApiCallInit {
  /** Defaults to GET. */
  method?: string | undefined;
  /** JSON-serialised when present. */
  body?: unknown;
  /** Extra headers; they win over the defaults set here. */
  headers?: Record<string, string> | undefined;
}

/** `/v1/...` path (with optional query string) relative to the API root, never `/api/...`. */
export async function apiCall<T>(path: string, init: ApiCallInit = {}): Promise<ApiResult<T>> {
  // Request headers first: during `next build` a prerender attempt bails out to dynamic rendering
  // here, before the API instance (and its Postgres pool) is ever touched at build time.
  const incoming = await headers();
  const cookie = incoming.get('cookie');
  const origin = incoming.get('origin');
  const secFetchSite = incoming.get('sec-fetch-site');

  let app;
  try {
    app = await getApi();
  } catch {
    // Already logged (redacted) by `getApi`; the caller gets the same envelope the bridge sends.
    return {
      ok: false,
      status: 503,
      error: { code: 'UPSTREAM_UNAVAILABLE', message: 'API unavailable', requestId: 'n/a' },
      setCookies: [],
    };
  }

  const method = (init.method ?? 'GET').toUpperCase();
  const hasBody = init.body !== undefined;

  // Same trust rule as the public bridge; `undefined` leaves light-my-request's default peer.
  const remoteAddress = trustedClientIp(incoming, {
    onVercel: process.env.VERCEL === '1',
    trustProxy: app.env.TRUST_PROXY,
  });

  const requestHeaders: Record<string, string> = {
    accept: 'application/json',
    ...browserOriginHeaders({ origin, secFetchSite, appBaseUrl: app.env.APP_BASE_URL }),
    ...(cookie !== null ? { cookie } : {}),
    ...(hasBody ? { 'content-type': 'application/json' } : {}),
    ...init.headers,
  };

  const response = await app.inject({
    method: method as 'GET',
    url: path,
    headers: requestHeaders,
    ...(remoteAddress !== undefined ? { remoteAddress } : {}),
    ...(hasBody ? { payload: JSON.stringify(init.body) } : {}),
  });

  const status = response.statusCode;
  const setCookies = setCookieList(response.headers['set-cookie']);
  const json = parseJson(response.body);

  if (status < 400) {
    return { ok: true, status, data: json as T, setCookies };
  }
  return { ok: false, status, error: toApiError(json, status, response.headers), setCookies };
}

/**
 * The CSRF-relevant headers for the injected request: the browser's own `origin` /
 * `sec-fetch-site` when the incoming request carried either, otherwise `origin: APP_BASE_URL`
 * (what a same-origin form post asserts). Pure; exported for the unit tests.
 */
export function browserOriginHeaders(input: {
  origin: string | null;
  secFetchSite: string | null;
  appBaseUrl: string;
}): Record<string, string> {
  const out: Record<string, string> = {};
  if (input.origin !== null && input.origin !== '') out['origin'] = input.origin;
  if (input.secFetchSite !== null && input.secFetchSite !== '') {
    out['sec-fetch-site'] = input.secFetchSite;
  }
  if (Object.keys(out).length === 0) out['origin'] = input.appBaseUrl;
  return out;
}

function setCookieList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return typeof value === 'string' ? [value] : [];
}

function parseJson(body: string): unknown {
  if (body === '') return undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

function isEnvelope(value: unknown): value is { error: ApiErrorBody } {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const error = (value as { error: unknown }).error;
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { code?: unknown }).code === 'string' &&
    typeof (error as { message?: unknown }).message === 'string'
  );
}

function toApiError(
  json: unknown,
  status: number,
  responseHeaders: Record<string, unknown>,
): ApiErrorBody {
  if (isEnvelope(json)) return json.error;
  const requestId = responseHeaders['x-request-id'];
  return {
    code: 'INTERNAL',
    message: `API responded with status ${status}`,
    requestId: typeof requestId === 'string' ? requestId : 'n/a',
  };
}

// ---------------------------------------------------------------------------
// Set-Cookie -> cookies().set()
// ---------------------------------------------------------------------------

export type SameSite = 'lax' | 'strict' | 'none';

export interface ParsedSetCookie {
  name: string;
  value: string;
  maxAge?: number | undefined;
  expires?: Date | undefined;
  path?: string | undefined;
  domain?: string | undefined;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: SameSite | undefined;
}

/**
 * Parse one `Set-Cookie` header (RFC 6265 §5.2). Attribute names are case-insensitive; unknown
 * attributes are ignored; a malformed `Max-Age` or `Expires` is dropped rather than guessed.
 * Returns `undefined` when there is no `name=value` pair.
 */
export function parseSetCookie(header: string): ParsedSetCookie | undefined {
  const [pair, ...attributes] = header.split(';');
  if (pair === undefined) return undefined;
  const eq = pair.indexOf('=');
  if (eq <= 0) return undefined;
  const name = pair.slice(0, eq).trim();
  if (name === '') return undefined;
  const value = pair.slice(eq + 1).trim();

  const parsed: ParsedSetCookie = { name, value, httpOnly: false, secure: false };
  for (const raw of attributes) {
    const attr = raw.trim();
    if (attr === '') continue;
    const sep = attr.indexOf('=');
    const key = (sep === -1 ? attr : attr.slice(0, sep)).trim().toLowerCase();
    const val = sep === -1 ? '' : attr.slice(sep + 1).trim();
    switch (key) {
      case 'max-age': {
        if (/^-?\d+$/.test(val)) parsed.maxAge = Number(val);
        break;
      }
      case 'expires': {
        const date = new Date(val);
        if (!Number.isNaN(date.getTime())) parsed.expires = date;
        break;
      }
      case 'path':
        if (val !== '') parsed.path = val;
        break;
      case 'domain':
        if (val !== '') parsed.domain = val;
        break;
      case 'httponly':
        parsed.httpOnly = true;
        break;
      case 'secure':
        parsed.secure = true;
        break;
      case 'samesite': {
        const lower = val.toLowerCase();
        if (lower === 'lax' || lower === 'strict' || lower === 'none') parsed.sameSite = lower;
        break;
      }
      default:
        break;
    }
  }
  return parsed;
}

/** The argument `cookies().set(...)` receives for a parsed header. */
export function toResponseCookie(parsed: ParsedSetCookie): {
  name: string;
  value: string;
  maxAge?: number;
  expires?: Date;
  path?: string;
  domain?: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: SameSite;
} {
  return {
    name: parsed.name,
    value: parsed.value,
    httpOnly: parsed.httpOnly,
    secure: parsed.secure,
    ...(parsed.maxAge !== undefined ? { maxAge: parsed.maxAge } : {}),
    ...(parsed.expires !== undefined ? { expires: parsed.expires } : {}),
    ...(parsed.path !== undefined ? { path: parsed.path } : {}),
    ...(parsed.domain !== undefined ? { domain: parsed.domain } : {}),
    ...(parsed.sameSite !== undefined ? { sameSite: parsed.sameSite } : {}),
  };
}

/**
 * Write every `Set-Cookie` from an API reply into the Next response. Server actions and route
 * handlers only (Next throws on cookie writes during rendering). A `Max-Age=0` header (logout)
 * expires the cookie in the browser the same way the API would have.
 */
export async function applySetCookies(setCookies: string[]): Promise<void> {
  if (setCookies.length === 0) return;
  const jar = await cookies();
  for (const header of setCookies) {
    const parsed = parseSetCookie(header);
    if (parsed === undefined) continue;
    jar.set(toResponseCookie(parsed));
  }
}
