import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { IDENTITY_TABLES, RLS_TABLES, TABLE_NAMES, TENANT_TABLES, schema } from './index.js';

describe('@veilcommerce/db schema (no database required)', () => {
  const schemaTables = Object.values(schema).filter((v) => is(v, PgTable));

  it('declares exactly the sixteen plan section 4 tables plus the two M1 account tables', () => {
    expect(TABLE_NAMES).toHaveLength(18);
    expect(new Set(TABLE_NAMES).size).toBe(TABLE_NAMES.length);
    expect(schemaTables.map((t) => getTableName(t)).sort()).toEqual([...TABLE_NAMES].sort());
    expect(IDENTITY_TABLES).toEqual([
      'users',
      'organizations',
      'memberships',
      'user_credentials',
      'sessions',
    ]);
    expect([...RLS_TABLES].sort()).toEqual([...TABLE_NAMES].sort());
  });

  it('every tenant table has a store_id column; non-tenant tables do not', () => {
    for (const table of schemaTables) {
      const name = getTableName(table);
      const columns = Object.values(table).map((c) => (c as { name?: string }).name);
      const hasStoreId = columns.includes('store_id') || name === 'stores';
      expect(hasStoreId, `${name} store_id presence`).toBe(
        (TENANT_TABLES as ReadonlyArray<string>).includes(name),
      );
    }
  });
});
