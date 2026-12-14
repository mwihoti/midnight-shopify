/**
 * Server-side sessions (M1 design §4.1, ADR-0011).
 *
 * Cookie `vc_session=<token>`: 32 random bytes, base64url (43 chars). The database only holds the
 * hex SHA-256 of the token (`sessions.token_hash`); `hashToken` is the single place that computes it.
 *
 * `registerSession(app, ...)` adds an `onRequest` hook that, when the cookie is present and looks
 * like one of ours, resolves it through `sessionsRepository.resolveSession` under `withPublicScope`
 * (the SECURITY DEFINER lookup, one of the two reviewed identity call sites in packages/db/README.md)
 * and sets `request.user = { id }`; otherwise `request.user = null`. That is the ONLY source of the
 * caller's identity: no header, query string or body field is ever consulted for a user id.
 *
 * `issueSession` / `clearSession` write the cookie with the attributes from design §4.1:
 * HttpOnly; Path=/; SameSite=Lax; Max-Age=SESSION_TTL_HOURS*3600; Secure when APP_BASE_URL is
 * https OR APP_ENV !== 'local'. `clearSession` sends the same attributes with Max-Age=0.
 *
 * Like `useRawBody`, this is a plain function applied to the root instance (no plugin
 * encapsulation) so the decorators are visible to every route.
 */
import { createHash, randomBytes } from 'node:crypto';

import type { ApiEnv } from '@veilcommerce/config';
import { type DbHandle, sessionsRepository, withPublicScope } from '@veilcommerce/db';
import { AppError } from '@veilcommerce/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export const SESSION_COOKIE = 'vc_session';

/** 32 random bytes, base64url without padding. */
const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface SessionUser {
  /** `users.id` resolved from the session row. Never a client-supplied value. */
  id: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** `{ id }` when the request carried a live session cookie, otherwise null. */
    user: SessionUser | null;
  }
}

export function generateSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/** hex SHA-256 of the cookie value; the only form that is ever stored or queried. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** True when a cookie value has the shape we issue; anything else skips the database round trip. */
export function looksLikeSessionToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value);
}

export interface SessionCookieSettings {
  /** Max-Age in seconds (SESSION_TTL_HOURS * 3600). */
  maxAgeSeconds: number;
  secure: boolean;
}

export function sessionCookieSettings(
  env: Pick<ApiEnv, 'APP_BASE_URL' | 'APP_ENV' | 'SESSION_TTL_HOURS'>,
): SessionCookieSettings {
  return {
    maxAgeSeconds: env.SESSION_TTL_HOURS * 3600,
    secure: env.APP_BASE_URL.startsWith('https:') || env.APP_ENV !== 'local',
  };
}

function cookieAttributes(settings: SessionCookieSettings) {
  return {
    httpOnly: true,
    path: '/',
    sameSite: 'lax' as const,
    secure: settings.secure,
  };
}

/** Set the session cookie on `reply` (register / login). */
export function issueSession(
  reply: FastifyReply,
  input: { token: string; settings: SessionCookieSettings },
): void {
  reply.setCookie(SESSION_COOKIE, input.token, {
    ...cookieAttributes(input.settings),
    maxAge: input.settings.maxAgeSeconds,
  });
}

/** Expire the session cookie on `reply` (logout): same attributes, Max-Age=0. */
export function clearSession(reply: FastifyReply, settings: SessionCookieSettings): void {
  reply.clearCookie(SESSION_COOKIE, cookieAttributes(settings));
}

/** The raw cookie value on this request, if any (used by logout to revoke exactly this session). */
export function sessionTokenOf(request: FastifyRequest): string | undefined {
  const value = request.cookies[SESSION_COOKIE];
  return looksLikeSessionToken(value) ? value : undefined;
}

/** 401 UNAUTHENTICATED unless the request carries a live session. */
export function requireUser(request: FastifyRequest): SessionUser {
  if (request.user === null) {
    throw new AppError('UNAUTHENTICATED');
  }
  return request.user;
}

export interface RegisterSessionOptions {
  db: DbHandle;
}

/**
 * Decorate `request.user` and resolve the cookie on every request. Must run after
 * `@fastify/cookie` (which parses `request.cookies` in its own onRequest hook).
 */
export function registerSession(app: FastifyInstance, options: RegisterSessionOptions): void {
  app.decorateRequest('user', null);

  app.addHook('onRequest', async (request) => {
    request.user = null;
    const token = sessionTokenOf(request);
    if (token === undefined) return;
    const tokenHash = hashToken(token);
    const userId = await withPublicScope(options.db, (scope) =>
      sessionsRepository.resolveSession(scope, tokenHash),
    );
    if (userId !== null) {
      request.user = { id: userId };
    }
  });
}
