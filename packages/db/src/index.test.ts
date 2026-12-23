import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import type { PublicStoreScope, StoreScope, Tx } from './index.js';
import {
  ALLOWED_PRODUCT_TRANSITIONS,
  ASSET_STATES,
  IDENTITY_TABLES,
  PRODUCT_PAGE_LIMIT_MAX,
  PRODUCT_STATUSES,
  PUBLIC_CATALOG_SCOPE_KIND,
  RLS_TABLES,
  SCOPE_KIND_SETTING,
  TABLE_NAMES,
  TENANT_TABLES,
  TENANT_SCOPE_KIND,
  canChangeProductSlug,
  canTransitionProduct,
  decodeProductCursor,
  encodeProductCursor,
  schema,
  statusTransitionVerb,
} from './index.js';
import { isAppError } from '@veilcommerce/shared';

describe('@veilcommerce/db schema (no database required)', () => {
  const schemaTables = Object.values(schema).filter((v) => is(v, PgTable));

  it('declares exactly the plan section 4 tables, the two M1 account tables and the two challenge tables', () => {
    expect(TABLE_NAMES).toHaveLength(20);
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

  // M2 (drizzle/0006): the asset quarantine state machine and the catalogue status vocabulary.
  it('asset_state and product_status enums carry exactly the documented labels', () => {
    expect(ASSET_STATES).toEqual(['pending', 'verified', 'quarantined']);
    expect(PRODUCT_STATUSES).toEqual(['draft', 'published', 'archived']);
    // @veilcommerce/shared mirrors both arrays; keeping them identical is the whole point of the
    // comment in src/schema/enums.ts.
    expect(schema.assetStateEnum.enumValues).toEqual([...ASSET_STATES]);
    expect(schema.productStatusEnum.enumValues).toEqual([...PRODUCT_STATUSES]);
  });
});

/** A uuid-shaped id; the cursor codec refuses anything that is not one. */
const PRODUCT_UUID = 'de000000-0000-4000-8000-0000000000c1';

describe('@veilcommerce/db M2 catalogue rules (no database required)', () => {
  it('product transitions mirror the store ones: archived restores to draft only', () => {
    expect(ALLOWED_PRODUCT_TRANSITIONS).toEqual({
      draft: ['published', 'archived'],
      published: ['draft', 'archived'],
      archived: ['draft'],
    });
    expect(canTransitionProduct('draft', 'published')).toBe(true);
    expect(canTransitionProduct('published', 'archived')).toBe(true);
    expect(canTransitionProduct('archived', 'draft')).toBe(true);
    // The one arc that does not exist: an archived product is restored, reviewed, then published.
    expect(canTransitionProduct('archived', 'published')).toBe(false);
    // Asking for the current status again is always a no-op, never an error.
    for (const status of PRODUCT_STATUSES) {
      expect(canTransitionProduct(status, status)).toBe(true);
    }
  });

  it('a slug freezes on the first publish and stays frozen after unpublishing', () => {
    expect(canChangeProductSlug(null)).toBe(true);
    expect(canChangeProductSlug(undefined)).toBe(true);
    // published_at is never cleared, so a slug that has been public can never be freed.
    expect(canChangeProductSlug(new Date('2026-01-01T00:00:00Z'))).toBe(false);
    expect(canChangeProductSlug('2026-01-01T00:00:00.000Z')).toBe(false);
  });

  it('status transitions get the same verb in the audit trail as a store does', () => {
    expect(statusTransitionVerb('draft', 'published')).toBe('publish');
    expect(statusTransitionVerb('published', 'draft')).toBe('unpublish');
    // archived -> draft is a restore, not an unpublish: different operator intent, same status.
    expect(statusTransitionVerb('archived', 'draft')).toBe('restore');
    expect(statusTransitionVerb('draft', 'archived')).toBe('archive');
    expect(statusTransitionVerb('draft', 'something-else')).toBe('update');
  });

  it('the keyset cursor round-trips at microsecond precision and rejects anything it did not mint', () => {
    // Microseconds, not milliseconds: drizzle maps timestamptz to a millisecond-precision Date, and
    // a cursor rounded down to the millisecond re-includes the boundary row on the next page.
    const position = { cursorAt: '2026-12-14T10:11:12.345678Z', id: PRODUCT_UUID };
    const cursor = encodeProductCursor(position);
    expect(cursor).not.toContain('|'); // opaque: base64url, not a readable pair
    expect(decodeProductCursor(cursor)).toEqual(position);

    const rejected = (value: string) => {
      try {
        decodeProductCursor(value);
        return 'accepted';
      } catch (error) {
        return isAppError(error) && error.code === 'VALIDATION_FAILED'
          ? (error.details?.['field'] as string)
          : 'wrong error';
      }
    };
    expect(rejected('')).toBe('cursor');
    expect(rejected('not-a-cursor')).toBe('cursor');
    // Well-formed base64url, nonsense payload.
    expect(rejected(Buffer.from('nope', 'utf8').toString('base64url'))).toBe('cursor');
    // Separator present but no timestamp / no id.
    expect(rejected(Buffer.from(`|${PRODUCT_UUID}`, 'utf8').toString('base64url'))).toBe('cursor');
    expect(rejected(Buffer.from(`not-a-date|${PRODUCT_UUID}`, 'utf8').toString('base64url'))).toBe(
      'cursor',
    );
    // Millisecond precision is not the format we mint, so it is refused rather than silently
    // paginating past a row.
    expect(
      rejected(
        Buffer.from(`2026-12-14T10:11:12.345Z|${PRODUCT_UUID}`, 'utf8').toString('base64url'),
      ),
    ).toBe('cursor');
    expect(
      rejected(Buffer.from('2026-12-14T10:11:12.345678Z|', 'utf8').toString('base64url')),
    ).toBe('cursor');
    // Both halves are cast in SQL (::timestamptz, ::uuid), so a non-uuid id must be a 400, not a 500.
    expect(
      rejected(
        Buffer.from("2026-12-14T10:11:12.345678Z|'; DROP TABLE products --", 'utf8').toString(
          'base64url',
        ),
      ),
    ).toBe('cursor');
  });

  it('PRODUCT_PAGE_LIMIT_MAX matches the API pagination contract', () => {
    expect(PRODUCT_PAGE_LIMIT_MAX).toBe(100);
  });

  it('a StoreScope and a PublicStoreScope are not interchangeable', () => {
    expect(SCOPE_KIND_SETTING).toBe('app.scope_kind');
    expect([TENANT_SCOPE_KIND, PUBLIC_CATALOG_SCOPE_KIND]).toEqual(['tenant', 'public_catalog']);

    const tx = undefined as unknown as Tx;
    const merchant: StoreScope = { tx, storeId: 'de000000-0000-4000-8000-000000000010' };
    const buyer: PublicStoreScope = {
      tx,
      storeId: 'de000000-0000-4000-8000-000000000010',
      publicCatalog: true,
    };
    const needsStoreScope = (scope: StoreScope) => scope.storeId;
    const needsPublicStoreScope = (scope: PublicStoreScope) => scope.storeId;

    // The markers are what stop a storefront transaction reaching a merchant repository and vice
    // versa; both structural shapes are otherwise identical.
    // @ts-expect-error a PublicStoreScope must never satisfy StoreScope
    needsStoreScope(buyer);
    // @ts-expect-error a StoreScope must never satisfy PublicStoreScope
    needsPublicStoreScope(merchant);

    expect(needsStoreScope(merchant)).toBe(buyer.storeId);
  });
});
