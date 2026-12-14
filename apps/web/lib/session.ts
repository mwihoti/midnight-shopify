/**
 * Who is signed in, for server components and actions (M1 design §5.1).
 *
 * Server-only (goes through `lib/api/server.ts`). `getCurrentUser()` is memoised per request with
 * React `cache`, so a layout and the page it wraps share one `GET /v1/auth/me`. Identity comes
 * from the API resolving the `vc_session` cookie; nothing here reads or trusts a user id from
 * anywhere else (ADR-0011).
 *
 * `requireUser(nextPath)` redirects anonymous visitors to `/login?next=...`. The `next` value is
 * only ever honoured when `safeNextPath` accepts it: a same-origin, absolute-path reference
 * (`/dashboard/...`), never a scheme-relative `//evil.example` or an absolute URL, so the login
 * page cannot become an open redirect.
 */
import type { MeDto } from '@veilcommerce/shared';
import { redirect } from 'next/navigation';
import { cache } from 'react';

import { apiCall } from './api/server';

/** Name of the API's session cookie; only used to clear a stale one after a 401 on logout. */
export const SESSION_COOKIE_NAME = 'vc_session';

export const LOGIN_PATH = '/login';
export const DEFAULT_AFTER_LOGIN_PATH = '/dashboard';

const MAX_NEXT_LENGTH = 2048;
/**
 * Printable ASCII only (`!`..`~`): a `Location` header cannot carry control bytes, spaces or
 * non-ASCII characters (Node throws `ERR_INVALID_CHAR` on U+2028, for instance, which would turn
 * a crafted `?next=` into a 500). A genuine path has everything else percent-encoded already.
 */
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

/**
 * Accept `value` as a post-login destination only when it is a relative path on this origin:
 * a string starting with exactly one `/` (not `//` or `/\`), made of printable ASCII only and of
 * a sane length. Anything else yields `undefined` and callers fall back to `/dashboard`.
 */
export function safeNextPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (value.length === 0 || value.length > MAX_NEXT_LENGTH) return undefined;
  if (!value.startsWith('/')) return undefined;
  if (value.startsWith('//') || value.startsWith('/\\')) return undefined;
  if (!PRINTABLE_ASCII.test(value)) return undefined;
  return value;
}

/** `/login` or `/login?next=<encoded>`; `nextPath` must already have passed `safeNextPath`. */
export function loginPath(nextPath?: string): string {
  return nextPath === undefined ? LOGIN_PATH : `${LOGIN_PATH}?next=${encodeURIComponent(nextPath)}`;
}

/** Where to send a user after a successful login. */
export function afterLoginPath(next: unknown): string {
  return safeNextPath(next) ?? DEFAULT_AFTER_LOGIN_PATH;
}

/**
 * The signed-in user with their organisations, or `null` when the request carries no live
 * session (401). Every other API failure throws (error boundary): a 429 or a 503 must surface as
 * an error, never as "signed out", or a rate-limited visitor would be shown the login page while
 * holding a valid session.
 */
export const getCurrentUser = cache(async (): Promise<MeDto | null> => {
  const result = await apiCall<MeDto>('/v1/auth/me');
  if (result.ok) return result.data;
  if (result.status === 401) return null;
  throw new Error(sessionLookupFailure(result.status, result.error.code, result.error.requestId));
});

/** Message for a failed session lookup; names the two expected transient cases. */
export function sessionLookupFailure(status: number, code: string, requestId: string): string {
  const detail = `${code} (status ${status}, request ${requestId})`;
  if (status === 429) {
    return `Session lookup rate limited: GET /v1/auth/me answered ${detail}; the client sent too many requests in a minute, retry shortly`;
  }
  if (status === 503) {
    return `Session lookup unavailable: GET /v1/auth/me answered ${detail}; the API instance (or its database) is not reachable`;
  }
  return `GET /v1/auth/me failed: ${detail}`;
}

/** The signed-in user, or a redirect to the login page (with a safe `next`). */
export async function requireUser(nextPath?: string): Promise<MeDto> {
  const me = await getCurrentUser();
  if (me === null) {
    redirect(loginPath(safeNextPath(nextPath)));
  }
  return me;
}
