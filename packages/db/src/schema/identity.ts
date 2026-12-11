/**
 * Identity and organisation tables (plan section 4: users, organizations, memberships).
 *
 * These are org-level, not store-level, so the store policies do not apply. They are covered by the
 * identity policies in `drizzle/0002_rls_identity_public_read.sql`, keyed on `app.current_user_id`
 * (set by `withUserScope()` from the verified Supabase identity): own row, same-organisation
 * members (read), own organisations and rosters. Org permissions (roles) are still derived from
 * `memberships` by the API; RLS is the backstop.
 */
import { index, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';

import { createdAt, timestamptz, updatedAt, uuidPrimaryKey } from './columns.js';
import { membershipRoleEnum } from './enums.js';

export const users = pgTable(
  'users',
  {
    id: uuidPrimaryKey(),
    /** Supabase Auth `auth.users.id`. The API only ever trusts this from a verified JWT. */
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
