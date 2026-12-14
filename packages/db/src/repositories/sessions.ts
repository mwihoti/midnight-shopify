/**
 * Server-side sessions repository (M1, ADR-0011).
 *
 * The cookie carries a 32-byte random token; the database only ever holds its hex SHA-256
 * (`token_hash`). Hashing happens in the API, so a database read can never yield a usable cookie.
 *
 *   - `UserScope` (withUserScope): create and revoke the scoped user's own sessions, backed by
 *     `sessions_self`. Another user's sessions are invisible and unwritable.
 *   - `PublicScope` (withPublicScope): resolve a cookie to a user id on every request, BEFORE any
 *     user scope exists, via `veilcommerce_session_user_id()` (SECURITY DEFINER, drizzle/0005) -
 *     one of the two reviewed identity call sites listed in packages/db/README.md. The function
 *     returns null for unknown, revoked and expired sessions and for deleted users, and touches
 *     `last_seen_at` at most every 5 minutes.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';

import type { PublicScope, UserScope } from '../client.js';
import { sessions } from '../schema/index.js';

/** `user_agent` is stored truncated to this many characters (design section 3.1). */
export const SESSION_USER_AGENT_MAX_LENGTH = 256;

export interface CreateSessionInput {
  /** hex SHA-256 of the raw cookie token. Never the token. */
  tokenHash: string;
  expiresAt: Date;
  userAgent?: string | null | undefined;
}

export const sessionsRepository = {
  /** Open a session for the scoped user. Returns the session id (not the token, which only the caller has). */
  async createSession(scope: UserScope, input: CreateSessionInput): Promise<{ id: string }> {
    const userAgent =
      typeof input.userAgent === 'string' && input.userAgent.length > 0
        ? input.userAgent.slice(0, SESSION_USER_AGENT_MAX_LENGTH)
        : null;
    const rows = await scope.tx
      .insert(sessions)
      .values({
        userId: scope.userId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        userAgent,
      })
      .returning({ id: sessions.id });
    const row = rows[0];
    if (!row) throw new Error('sessions insert returned no row');
    return row;
  },

  /**
   * Cookie -> user id, or null. Runs `veilcommerce_session_user_id()` (SECURITY DEFINER) because the
   * request has no user scope until this returns. The result is the ONLY source of `request.user`.
   */
  async resolveSession(scope: PublicScope, tokenHash: string): Promise<string | null> {
    const rows = await scope.tx.execute<{ user_id: string | null }>(
      sql`SELECT veilcommerce_session_user_id(${tokenHash}) AS user_id`,
    );
    return rows[0]?.user_id ?? null;
  },

  /** Revoke one of the scoped user's sessions (logout). Returns whether a live session was revoked. */
  async revokeSession(scope: UserScope, tokenHash: string): Promise<boolean> {
    const rows = await scope.tx
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(sessions.userId, scope.userId),
          eq(sessions.tokenHash, tokenHash),
          isNull(sessions.revokedAt),
        ),
      )
      .returning({ id: sessions.id });
    return rows.length > 0;
  },

  /** Revoke every live session of the scoped user (password change, "sign out everywhere"). Returns the count. */
  async revokeAllSessions(scope: UserScope): Promise<number> {
    const rows = await scope.tx
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.userId, scope.userId), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    return rows.length;
  },
} as const;
