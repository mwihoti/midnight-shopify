/**
 * stores - the tenant root (plan section 4). Every store-scoped table carries a `store_id`
 * column that points here and is covered by the RLS policies in `drizzle/0001_rls_tenant_roles.sql`.
 * `drizzle/0002_rls_identity_public_read.sql` adds the two pre-scope paths on this table: published
 * stores are readable by any app-role transaction (storefront slug lookup) and organisation members
 * manage their organisation's stores under `withUserScope()`.
 */
import { sql } from 'drizzle-orm';
import { char, check, index, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';

import {
  CURRENCY_CHECK_PATTERN,
  createdAt,
  timestamptz,
  updatedAt,
  uuidPrimaryKey,
} from './columns.js';
import { storeStatusEnum } from './enums.js';
import { organizations } from './identity.js';

export const stores = pgTable(
  'stores',
  {
    id: uuidPrimaryKey(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    /** Globally unique; validated against `storeSlugSchema` (reserved words refused) by the app. */
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    status: storeStatusEnum('status').notNull().default('draft'),
    /** Sanitised theme tokens only - never arbitrary JavaScript (plan section 9). */
    themeJson: jsonb('theme_json')
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Store display / settlement currency, ISO-4217 upper-case. */
    currency: char('currency', { length: 3 }).notNull().default('USD'),
    /** Public storefront blurb, <= 500 characters (validated by the app, M1). */
    description: text('description'),
    /** Public support contact (`emailSchema`, lower-cased by the app). Nullable. */
    supportEmail: text('support_email'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    publishedAt: timestamptz('published_at'),
  },
  (t) => [
    unique('stores_slug_unique').on(t.slug),
    index('stores_org_id_idx').on(t.orgId),
    index('stores_status_idx').on(t.status),
    check('stores_currency_iso4217_check', sql`${t.currency} ~ ${CURRENCY_CHECK_PATTERN}`),
  ],
);
