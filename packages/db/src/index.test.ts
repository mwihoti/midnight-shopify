import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { TABLE_NAMES, TENANT_TABLES, schema } from './index.js';

describe('@veilcommerce/db schema (no database required)', () => {
  const schemaTables = Object.values(schema).filter((v) => is(v, PgTable));

  it('declares exactly the sixteen plan section 4 tables', () => {
    expect(TABLE_NAMES).toHaveLength(16);
    expect(new Set(TABLE_NAMES).size).toBe(TABLE_NAMES.length);
    expect(schemaTables.map((t) => getTableName(t)).sort()).toEqual([...TABLE_NAMES].sort());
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
