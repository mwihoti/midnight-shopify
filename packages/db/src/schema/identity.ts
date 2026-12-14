/**
 * Identity and organisation tables (plan section 4: users, organizations, memberships) plus the
 * built-in account tables added in M1 (ADR-0011: user_credentials, sessions).
 *
 * These are org-level, not store-level, so the store policies do not apply. They are covered by the
 * identity policies in `drizzle/0002_rls_identity_public_read.sql` and
 * `drizzle/0005_accounts_sessions.sql`, keyed on `app.current_user_id` (set by `withUserScope()`
 * from the verified session): own row, same-organisation members (read), own organisations and
 * rosters, own credentials and sessions. Org permissions (roles) are still derived from
 * `memberships` by the API; RLS is the backstop.
 *
 * Two SECURITY DEFINER functions (`veilcommerce_login_lookup`, `veilcommerce_session_user_id`,
 * drizzle/0005) are the only identity reads that run before a user scope exists (login, cookie
 * resolution). They are reviewed call sites, listed in packages/db/README.md.
 */
import { index, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';

import { createdAt, timestamptz, updatedAt, uuidPrimaryKey } from './columns.js';
import { membershipRoleEnum } from './enums.js';

export const users = pgTable(
  'users',
  {
    id: uuidPrimaryKey(),
    /**
     * Identity-provider subject. For built-in accounts (ADR-0011) a random UUID generated at
     * registration; a future external provider stores its subject id here. Never client-supplied.
     */
    authUserId: uuid('auth_user_id').notNull(),
    /** PII. Lower-cased by the application (`emailSchema`), unique across the platform. */
    email: text('email').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** Set when the account is scheduled for deletion (retention policy, plan section 9). */
    deletedAt: timestamptz('deleted_at'),
  },
  (t) => [
    unique('users_auth_user_id_unique').on(t.authUserId),
    unique('users_email_unique').on(t.email),
  ],
);

export const organizations = pgTable(
  'organizations',
  {
    id: uuidPrimaryKey(),
    name: text('name').notNull(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('organizations_owner_id_idx').on(t.ownerId)],
);

export const memberships = pgTable(
  'memberships',
  {
    id: uuidPrimaryKey(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: membershipRoleEnum('role').notNull().default('member'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('memberships_org_id_user_id_unique').on(t.orgId, t.userId),
    index('memberships_user_id_idx').on(t.userId),
  ],
);

/**
 * Built-in account credentials (ADR-0011). One row per user; the password is stored only as an
 * scrypt hash (`scrypt$<N>$<r>$<p>$<salt_b64>$<hash_b64>`, 32-byte salt, 32-byte key, N=32768 r=8
 * p=1, computed by the API with node:crypto). RLS `user_credentials_self` restricts the app role
 * to the scoped user's own row; the login path reads through `veilcommerce_login_lookup()`.
 */
export const userCredentials = pgTable('user_credentials', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  passwordHash: text('password_hash').notNull(),
  passwordChangedAt: timestamptz('password_changed_at').notNull().defaultNow(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Server-side sessions (ADR-0011). `token_hash` is the hex SHA-256 of the 32-byte random token;
 * the raw token lives only in the `vc_session` cookie and is never stored. RLS `sessions_self`
 * restricts the app role to the scoped user's own sessions; cookie resolution goes through
 * `veilcommerce_session_user_id()`.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuidPrimaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** hex SHA-256 of the bearer token. Never the token itself. */
    tokenHash: text('token_hash').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz('expires_at').notNull(),
    lastSeenAt: timestamptz('last_seen_at').notNull().defaultNow(),
    revokedAt: timestamptz('revoked_at'),
    /** Truncated to 256 characters by the application before insert. */
    userAgent: text('user_agent'),
  },
  (t) => [
    unique('sessions_token_hash_unique').on(t.tokenHash),
    index('sessions_user_id_idx').on(t.userId),
  ],
);
