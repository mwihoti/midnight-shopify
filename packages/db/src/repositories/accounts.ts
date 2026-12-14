/**
 * Built-in accounts repository (M1, ADR-0011).
 *
 * Two access paths, each bound to the scope whose RLS policy backs it:
 *   - `UserScope` (withUserScope): registration and the "who am I" read. Registration inserts the
 *     `users` row with the id the caller ALREADY used for `withUserScope`, so `users_self`,
 *     `user_credentials_self`, `organizations_owner_write` and `memberships_owner_write` all accept
 *     the rows; a mismatched id is refused by RLS (42501) - the request never reaches the service
 *     role.
 *   - `PublicScope` (withPublicScope): the login lookup, which by definition runs before a user is
 *     known. It goes through `veilcommerce_login_lookup()` (SECURITY DEFINER, drizzle/0005), one of
 *     the two reviewed identity call sites listed in packages/db/README.md. It returns the scrypt
 *     hash for the API to verify; the repository never sees or compares a password.
 *
 * `userId` comes from server-side generation (`crypto.randomUUID()` in the register handler) and
 * `email` from `emailSchema`; neither is ever trusted from a client beyond validation.
 */
import { randomUUID } from 'node:crypto';

import { and, eq, isNull, sql } from 'drizzle-orm';

import type { PublicScope, UserScope } from '../client.js';
import { memberships, organizations, userCredentials, users } from '../schema/index.js';
import { translatePgError } from './pg-errors.js';

export interface RegisterAccountInput {
  /** Pre-generated `users.id`; MUST equal the id the caller passed to `withUserScope`. */
  userId: string;
  /** Already validated and lower-cased by `emailSchema`; lower-cased again defensively here. */
  email: string;
  /** `scrypt$<N>$<r>$<p>$<salt_b64>$<hash_b64>` computed by the API. Never a password. */
  passwordHash: string;
  orgName: string;
}

export interface AccountUser {
  id: string;
  email: string;
  createdAt: Date;
}

export interface RegisteredAccount {
  user: AccountUser;
  org: { id: string; name: string };
}

export interface LoginLookup {
  userId: string;
  passwordHash: string;
}

export const accountsRepository = {
  /**
   * Create the user, their credentials, their first organisation (owner_id = user) and the owner
   * membership, all inside the scope transaction. A duplicate e-mail surfaces as
   * `AppError('CONFLICT', { details: { field: 'email' } })`; any other failure rolls everything back.
   */
  async registerAccount(scope: UserScope, input: RegisterAccountInput): Promise<RegisteredAccount> {
    try {
      const [user] = await scope.tx
        .insert(users)
        .values({
          id: input.userId,
          authUserId: randomUUID(),
          email: input.email.trim().toLowerCase(),
        })
        .returning({ id: users.id, email: users.email, createdAt: users.createdAt });
      if (!user) throw new Error('users insert returned no row');

      await scope.tx
        .insert(userCredentials)
        .values({ userId: user.id, passwordHash: input.passwordHash });

      const [org] = await scope.tx
        .insert(organizations)
        .values({ name: input.orgName, ownerId: user.id })
        .returning({ id: organizations.id, name: organizations.name });
      if (!org) throw new Error('organizations insert returned no row');

      await scope.tx.insert(memberships).values({ orgId: org.id, userId: user.id, role: 'owner' });

      return { user, org };
    } catch (error) {
      translatePgError(error, { unique: { users_email_unique: 'email' } });
    }
  },

  /**
   * Login path: `{ userId, passwordHash }` for a live account, or null when the e-mail is unknown or
   * the account is deleted. Runs `veilcommerce_login_lookup()` (SECURITY DEFINER) because no user
   * scope exists yet. The caller MUST verify the hash with a constant-time compare and run a dummy
   * scrypt on null so unknown and wrong-password take the same time.
   */
  async lookupLogin(scope: PublicScope, email: string): Promise<LoginLookup | null> {
    const rows = await scope.tx.execute<{ user_id: string; password_hash: string }>(
      sql`SELECT user_id, password_hash FROM veilcommerce_login_lookup(${email.trim().toLowerCase()})`,
    );
    const row = rows[0];
    return row ? { userId: row.user_id, passwordHash: row.password_hash } : null;
  },

  /** The scoped user's own row (`GET /v1/auth/me`), or null when it no longer exists / is deleted. */
  async getUser(scope: UserScope): Promise<AccountUser | null> {
    const rows = await scope.tx
      .select({ id: users.id, email: users.email, createdAt: users.createdAt })
      .from(users)
      .where(and(eq(users.id, scope.userId), isNull(users.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  },
} as const;
