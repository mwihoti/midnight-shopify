/**
 * CSRF guard for cookie-authenticated mutations (M1 design §4.1, THREAT_MODEL T15).
 *
 * The session cookie is `SameSite=Lax`, which already blocks cross-site POSTs in modern browsers.
 * This hook is the explicit, testable second layer. It applies to `POST`, `PUT`, `PATCH` and
 * `DELETE` requests. Requests that carry the session cookie must prove a same-origin initiator;
 * requests without it (register, login) carry no ambient authority but are still open to LOGIN CSRF
 * (a cross-site form post that logs the victim's browser into the attacker's account and installs
 * the attacker's cookie), so a browser that identifies itself as cross-site is refused there too,
 * while clients that send neither browser header (`curl`, server-to-server) are allowed through.
 *
 * Decision matrix (first matching row wins):
 *
 * | Method                   | Cookie | Sec-Fetch-Site           | Origin             | Referer origin     | Result          |
 * | ------------------------ | ------ | ------------------------ | ------------------ | ------------------ | --------------- |
 * | GET / HEAD / OPTIONS     | any    | any                      | any                | any                | allow           |
 * | POST/PUT/PATCH/DELETE    | absent | cross-site / same-site / other | any          | any                | 403 csrf (login CSRF) |
 * | POST/PUT/PATCH/DELETE    | absent | same-origin / none / absent | != APP_BASE_URL | any                | 403 csrf (login CSRF) |
 * | POST/PUT/PATCH/DELETE    | absent | same-origin / none / absent | = APP_BASE_URL or absent | any       | allow (no ambient authority; register/login are rate limited) |
 * | POST/PUT/PATCH/DELETE    | present| same-origin or none      | any                | any                | allow           |
 * | POST/PUT/PATCH/DELETE    | present| other / absent           | = APP_BASE_URL     | any                | allow           |
 * | POST/PUT/PATCH/DELETE    | present| other / absent           | != APP_BASE_URL    | any                | 403 csrf        |
 * | POST/PUT/PATCH/DELETE    | present| other / absent           | absent             | = APP_BASE_URL     | allow           |
 * | POST/PUT/PATCH/DELETE    | present| other / absent           | absent             | != / unparseable   | 403 csrf        |
 * | POST/PUT/PATCH/DELETE    | present| other / absent           | absent             | absent             | 403 csrf        |
 *
 * "Origin equals APP_BASE_URL" compares `new URL(APP_BASE_URL).origin` with the header value
 * (scheme + host + port); `Origin: null` therefore never matches. The rejection is
 * `403 FORBIDDEN` with `details.reason = 'csrf'`. The cookie-less rows never consult `Referer`
 * (browsers always send `Origin` on a cross-site POST; non-browser clients may send anything).
 *
 * One route is exempt, by an explicit entry rather than a pattern: `PUT /v1/uploads/:token`, the
 * development upload sink (M2 design §7.3), which is cookie-less because the HMAC token is the
 * credential. See {@link CSRF_EXEMPT_ROUTES}.
 *
 * Browsers send `Sec-Fetch-Site` automatically. Server-side callers (the Next.js server actions
 * that `inject` into this instance, `curl`) must forward the browser's `Origin` / `Sec-Fetch-Site`
 * headers or send `Origin: <APP_BASE_URL>` themselves (or, without a cookie, neither header).
 */
import { AppError } from '@veilcommerce/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { SESSION_COOKIE } from './session.js';

export const CSRF_GUARDED_METHODS: ReadonlySet<string> = new Set([
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

/**
 * The only routes exempt from the guard, listed EXPLICITLY by their route TEMPLATE (M2 design §7.3).
 *
 * Matching is against `request.routeOptions.url` - the template Fastify resolved, e.g.
 * `/v1/uploads/:token` - and never against the request path, so no prefix or pattern can widen this
 * set by accident: a path that merely looks like an exempt one (`/v1/uploads/x/y`) resolves to a
 * different template, or to none at all, and stays guarded.
 *
 * `PUT /v1/uploads/:token` is the development upload sink. It is cookie-less by design: the HMAC
 * token is the credential, the handler never reads `request.user`, and a browser PUT to it carries
 * no ambient authority that a cross-site attacker could borrow. Nothing else belongs here; adding a
 * cookie-authenticated route would be a CSRF hole.
 */
export const CSRF_EXEMPT_ROUTES: ReadonlySet<string> = new Set(['/v1/uploads/:token']);

const TRUSTED_FETCH_SITES: ReadonlySet<string> = new Set(['same-origin', 'none']);

export type CsrfVerdict = 'allow' | 'reject';

function originOf(value: string): string | undefined {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

function headerValue(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' ? value : undefined;
}

/** Pure decision so the matrix above can be unit tested without a server. */
export function csrfVerdict(input: {
  method: string;
  hasSessionCookie: boolean;
  secFetchSite: string | undefined;
  origin: string | undefined;
  referer: string | undefined;
  appOrigin: string;
  /** `request.routeOptions.url`: the resolved route TEMPLATE, checked against the exempt set. */
  route?: string | undefined;
}): CsrfVerdict {
  if (!CSRF_GUARDED_METHODS.has(input.method.toUpperCase())) return 'allow';
  if (input.route !== undefined && CSRF_EXEMPT_ROUTES.has(input.route)) return 'allow';
  const trustedFetchSite =
    input.secFetchSite !== undefined && TRUSTED_FETCH_SITES.has(input.secFetchSite.toLowerCase());
  if (!input.hasSessionCookie) {
    // Login CSRF: a browser that says it is cross-site, or names a foreign Origin, is refused even
    // though no session is at stake. Neither header present = not a browser form post: allow.
    if (input.secFetchSite !== undefined && !trustedFetchSite) return 'reject';
    if (input.origin !== undefined && input.origin !== input.appOrigin) return 'reject';
    return 'allow';
  }
  if (trustedFetchSite) return 'allow';
  if (input.origin !== undefined) {
    return input.origin === input.appOrigin ? 'allow' : 'reject';
  }
  if (input.referer !== undefined) {
    return originOf(input.referer) === input.appOrigin ? 'allow' : 'reject';
  }
  return 'reject';
}

export function csrfError(): AppError {
  return new AppError('FORBIDDEN', 'Cross-site request refused', { details: { reason: 'csrf' } });
}

export interface RegisterCsrfGuardOptions {
  /** `APP_BASE_URL`; only its origin is used. */
  appBaseUrl: string;
}

/**
 * Add the guard as an `onRequest` hook. Register after `@fastify/cookie` (it reads
 * `request.cookies`) and before any route; the verdict only needs the cookie's presence, not the
 * resolved user, so it does not depend on the session hook.
 */
export function registerCsrfGuard(app: FastifyInstance, options: RegisterCsrfGuardOptions): void {
  const appOrigin = new URL(options.appBaseUrl).origin;
  app.addHook('onRequest', async (request) => {
    const verdict = csrfVerdict({
      method: request.method,
      hasSessionCookie: request.cookies[SESSION_COOKIE] !== undefined,
      secFetchSite: headerValue(request, 'sec-fetch-site'),
      origin: headerValue(request, 'origin'),
      referer: headerValue(request, 'referer'),
      appOrigin,
      // Routing happens before `onRequest`, so the resolved template is already available.
      route: request.routeOptions?.url,
    });
    if (verdict === 'reject') {
      request.log.info(
        {
          method: request.method,
          url: request.url.split('?')[0],
          hasSessionCookie: request.cookies[SESSION_COOKIE] !== undefined,
        },
        'csrf guard rejected a cross-site mutation',
      );
      throw csrfError();
    }
  });
}
