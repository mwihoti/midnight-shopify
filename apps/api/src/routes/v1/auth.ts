/**
 * /v1/auth/* - built-in e-mail + password accounts and server-side sessions (M1 design §4.2,
 * ADR-0011).
 *
 *   POST /register  201 { user: { id, email }, org: { id, name } } + session cookie
 *   POST /login     200 { user: { id, email } } + session cookie
 *   POST /logout    204 + cleared cookie (the session row is revoked, not just the cookie)
 *   GET  /me        200 { user: { id, email, createdAt }, orgs: [{ id, name, role }] }
 *
 * Register and login carry no cookie, so the CSRF guard does not apply; they are rate limited to
 * 10/min per client IP instead (`AUTH_RATE_LIMIT`). Logout and me require a live session.
 *
 * Registration generates the user id here, hashes the password, then runs `registerAccount` and
 * `createSession` in ONE `withUserScope(userId)` transaction: the RLS self policies accept the
 * rows because the scope's user id matches, and a failure anywhere rolls everything back.
 *
 * Login refuses an unknown e-mail and a wrong password with the SAME 401 body, and verifies
 * against `DUMMY_HASH` when the e-mail is unknown so both paths cost one scrypt.
 *
 * Logs mention user ids only - never e-mail addresses, passwords or session tokens.
 */
import { randomUUID } from 'node:crypto';

import type { ApiEnv } from '@veilcommerce/config';
import {
  accountsRepository,
  organizationsRepository,
  sessionsRepository,
  withPublicScope,
  withUserScope,
} from '@veilcommerce/db';
import { AppError, loginBodySchema, orgNameSchema, registerBodySchema } from '@veilcommerce/shared';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import {
  loginResponseSchema,
  meResponseSchema,
  registerResponseSchema,
  toAuthUserDto,
  toOrgSummaryDto,
  toUserDto,
} from '../../lib/dto.js';
import { DUMMY_HASH, hashPassword, verifyPassword } from '../../lib/passwords.js';
import {
  clearSession,
  generateSessionToken,
  hashToken,
  issueSession,
  requireUser,
  sessionCookieSettings,
  sessionTokenOf,
} from '../../plugins/session.js';

/** Per-route limit for register and login (design §1 / §4.2): 10 per minute per client IP. */
export const AUTH_RATE_LIMIT = { max: 10, timeWindow: '1 minute' } as const;

/** One message for unknown e-mail and wrong password so neither can be told apart. */
export const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';

const FALLBACK_ORG_NAME = 'My organisation';

export function invalidCredentials(): AppError {
  return new AppError('UNAUTHENTICATED', INVALID_CREDENTIALS_MESSAGE);
}

/** `orgName` default: the e-mail local part when it is a valid organisation name. */
export function defaultOrgName(email: string): string {
  const local = email.split('@')[0] ?? '';
  const parsed = orgNameSchema.safeParse(local);
  return parsed.success ? parsed.data : FALLBACK_ORG_NAME;
}

function userAgentOf(request: FastifyRequest): string | undefined {
  const value = request.headers['user-agent'];
  return typeof value === 'string' ? value : undefined;
}

export interface AuthRouteOptions {
  env: ApiEnv;
}

export const authRoutes: FastifyPluginAsyncZod<AuthRouteOptions> = async (app, options) => {
  const cookie = sessionCookieSettings(options.env);
  const sessionTtlMs = options.env.SESSION_TTL_HOURS * 3600 * 1000;
  const newSession = () => ({
    token: generateSessionToken(),
    expiresAt: new Date(Date.now() + sessionTtlMs),
  });

  app.post(
    '/register',
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: { body: registerBodySchema, response: { 201: registerResponseSchema } },
    },
    async (request, reply) => {
      const { email, password } = request.body;
      const orgName = request.body.orgName ?? defaultOrgName(email);
      const userId = randomUUID();
      const passwordHash = await hashPassword(password);
      const session = newSession();
      const userAgent = userAgentOf(request);

      const account = await withUserScope(app.db, userId, async (scope) => {
        const registered = await accountsRepository.registerAccount(scope, {
          userId,
          email,
          passwordHash,
          orgName,
        });
        await sessionsRepository.createSession(scope, {
          tokenHash: hashToken(session.token),
          expiresAt: session.expiresAt,
          userAgent,
        });
        return registered;
      });

      issueSession(reply, { token: session.token, settings: cookie });
      request.log.info({ userId: account.user.id, orgId: account.org.id }, 'account registered');
      return reply.status(201).send({
        user: toAuthUserDto(account.user),
        org: { id: account.org.id, name: account.org.name },
      });
    },
  );

  app.post(
    '/login',
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: { body: loginBodySchema, response: { 200: loginResponseSchema } },
    },
    async (request, reply) => {
      const { email, password } = request.body;
      const lookup = await withPublicScope(app.db, (scope) =>
        accountsRepository.lookupLogin(scope, email),
      );
      // Always one scrypt: against the stored hash, or the dummy when the e-mail is unknown.
      const verified = await verifyPassword(password, lookup?.passwordHash ?? DUMMY_HASH);
      if (lookup === null || !verified) {
        throw invalidCredentials();
      }

      const session = newSession();
      const userAgent = userAgentOf(request);
      const user = await withUserScope(app.db, lookup.userId, async (scope) => {
        const current = await accountsRepository.getUser(scope);
        if (!current) throw invalidCredentials();
        await sessionsRepository.createSession(scope, {
          tokenHash: hashToken(session.token),
          expiresAt: session.expiresAt,
          userAgent,
        });
        return current;
      });

      issueSession(reply, { token: session.token, settings: cookie });
      request.log.info({ userId: user.id }, 'login succeeded');
      return { user: toAuthUserDto(user) };
    },
  );

  app.post('/logout', async (request, reply) => {
    const user = requireUser(request);
    const token = sessionTokenOf(request);
    if (token !== undefined) {
      await withUserScope(app.db, user.id, (scope) =>
        sessionsRepository.revokeSession(scope, hashToken(token)),
      );
    }
    clearSession(reply, cookie);
    request.log.info({ userId: user.id }, 'logout');
    return reply.status(204).send();
  });

  app.get('/me', { schema: { response: { 200: meResponseSchema } } }, async (request) => {
    const { id } = requireUser(request);
    const result = await withUserScope(app.db, id, async (scope) => {
      const user = await accountsRepository.getUser(scope);
      if (!user) return null;
      const orgs = await organizationsRepository.listForUser(scope);
      return { user, orgs };
    });
    // The session resolved but the user row is gone (deleted account): treat as signed out.
    if (result === null) throw new AppError('UNAUTHENTICATED');
    return { user: toUserDto(result.user), orgs: result.orgs.map(toOrgSummaryDto) };
  });
};
