import { describe, expect, it } from 'vitest';

import {
  STORE_DESCRIPTION_MAX_LENGTH,
  STORE_NAME_MAX_LENGTH,
  STORE_STATUSES,
  UPDATE_STORE_FIELDS,
  createStoreBodySchema,
  hexColorSchema,
  storeStatusSchema,
  storeThemeSchema,
  updateStoreBodySchema,
} from './stores.js';

const ORG_ID = '123e4567-e89b-12d3-a456-426614174000';

describe('STORE_STATUSES', () => {
  it('is draft | published | archived (same as the Postgres enum in packages/db)', () => {
    expect(STORE_STATUSES).toEqual(['draft', 'published', 'archived']);
    expect(storeStatusSchema.safeParse('published').success).toBe(true);
    expect(storeStatusSchema.safeParse('live').success).toBe(false);
  });
});

describe('storeThemeSchema', () => {
  it('accepts an empty theme and a lowercase-normalised #rrggbb accent colour', () => {
    expect(storeThemeSchema.parse({})).toEqual({});
    expect(storeThemeSchema.parse({ accentColor: ' #FFAA00 ' })).toEqual({
      accentColor: '#ffaa00',
    });
    expect(hexColorSchema.parse('#1E90FF')).toBe('#1e90ff');
  });

  it('rejects shorthand, alpha, named colours and non-hex', () => {
    for (const bad of ['#fff', '#ffaa0080', 'red', 'ffaa00', '#ggaa00', 'url(x)', '']) {
      expect(storeThemeSchema.safeParse({ accentColor: bad }).success, bad).toBe(false);
    }
  });

  it('is strict: unknown keys are rejected, not stripped', () => {
    const result = storeThemeSchema.safeParse({ accentColor: '#000000', fontUrl: 'https://x' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.code).toBe('unrecognized_keys');
    }
    expect(storeThemeSchema.safeParse({ css: 'body{}' }).success).toBe(false);
  });
});

describe('createStoreBodySchema', () => {
  it('normalises name, slug and currency and defaults currency to USD', () => {
    expect(createStoreBodySchema.parse({ name: '  Acme Prints ', slug: ' Acme-Prints ' })).toEqual({
      name: 'Acme Prints',
      slug: 'acme-prints',
      currency: 'USD',
    });
    expect(
      createStoreBodySchema.parse({
        name: 'Acme',
        slug: 'acme',
        currency: 'eur',
        orgId: ORG_ID.toUpperCase(),
      }),
    ).toEqual({ name: 'Acme', slug: 'acme', currency: 'EUR', orgId: ORG_ID });
  });

  it('bounds the name to 1..120 trimmed characters', () => {
    expect(createStoreBodySchema.safeParse({ name: '   ', slug: 'acme' }).success).toBe(false);
    expect(
      createStoreBodySchema.safeParse({ name: 'x'.repeat(STORE_NAME_MAX_LENGTH), slug: 'acme' })
        .success,
    ).toBe(true);
    expect(
      createStoreBodySchema.safeParse({ name: 'x'.repeat(STORE_NAME_MAX_LENGTH + 1), slug: 'acme' })
        .success,
    ).toBe(false);
  });

  it('applies the store slug rules (shape and reserved words) and the currency / orgId shapes', () => {
    expect(createStoreBodySchema.safeParse({ name: 'Acme', slug: 'admin' }).success).toBe(false);
    expect(createStoreBodySchema.safeParse({ name: 'Acme', slug: 'ab' }).success).toBe(false);
    expect(createStoreBodySchema.safeParse({ name: 'Acme', slug: 'a_b' }).success).toBe(false);
    expect(
      createStoreBodySchema.safeParse({ name: 'Acme', slug: 'acme', currency: 'USDC' }).success,
    ).toBe(false);
    expect(
      createStoreBodySchema.safeParse({ name: 'Acme', slug: 'acme', orgId: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(createStoreBodySchema.safeParse({ slug: 'acme' }).success).toBe(false);
  });
});

describe('updateStoreBodySchema', () => {
  it('requires at least one field', () => {
    const empty = updateStoreBodySchema.safeParse({});
    expect(empty.success).toBe(false);
    if (!empty.success) {
      expect(empty.error.issues[0]?.message).toMatch(/at least one of name, description/);
    }
    // Explicit undefined does not count as a provided field.
    expect(updateStoreBodySchema.safeParse({ name: undefined }).success).toBe(false);
    // Unknown keys are stripped, so they do not satisfy the rule either.
    expect(updateStoreBodySchema.safeParse({ colour: '#000000' }).success).toBe(false);
    expect(UPDATE_STORE_FIELDS).toEqual([
      'name',
      'description',
      'supportEmail',
      'themeJson',
      'slug',
      'status',
    ]);
  });

  it('accepts each field alone and null to clear description / supportEmail', () => {
    expect(updateStoreBodySchema.parse({ name: ' New name ' })).toEqual({ name: 'New name' });
    expect(updateStoreBodySchema.parse({ description: null })).toEqual({ description: null });
    expect(updateStoreBodySchema.parse({ description: ' Hand-made prints. ' })).toEqual({
      description: 'Hand-made prints.',
    });
    expect(updateStoreBodySchema.parse({ supportEmail: null })).toEqual({ supportEmail: null });
    expect(updateStoreBodySchema.parse({ supportEmail: ' Help@Acme.COM ' })).toEqual({
      supportEmail: 'help@acme.com',
    });
    expect(updateStoreBodySchema.parse({ themeJson: { accentColor: '#ABCDEF' } })).toEqual({
      themeJson: { accentColor: '#abcdef' },
    });
    expect(updateStoreBodySchema.parse({ slug: 'New-Slug' })).toEqual({ slug: 'new-slug' });
    expect(updateStoreBodySchema.parse({ status: 'published' })).toEqual({ status: 'published' });
  });

  it('rejects invalid values per field', () => {
    expect(updateStoreBodySchema.safeParse({ name: '' }).success).toBe(false);
    expect(
      updateStoreBodySchema.safeParse({ description: 'x'.repeat(STORE_DESCRIPTION_MAX_LENGTH + 1) })
        .success,
    ).toBe(false);
    expect(
      updateStoreBodySchema.safeParse({ description: 'x'.repeat(STORE_DESCRIPTION_MAX_LENGTH) })
        .success,
    ).toBe(true);
    expect(updateStoreBodySchema.safeParse({ supportEmail: 'nope' }).success).toBe(false);
    expect(updateStoreBodySchema.safeParse({ themeJson: { accentColor: 'red' } }).success).toBe(
      false,
    );
    expect(updateStoreBodySchema.safeParse({ themeJson: { extra: 1 } }).success).toBe(false);
    expect(updateStoreBodySchema.safeParse({ themeJson: null }).success).toBe(false);
    expect(updateStoreBodySchema.safeParse({ slug: 'api' }).success).toBe(false);
    expect(updateStoreBodySchema.safeParse({ slug: null }).success).toBe(false);
    expect(updateStoreBodySchema.safeParse({ status: 'deleted' }).success).toBe(false);
    expect(updateStoreBodySchema.safeParse({ name: null }).success).toBe(false);
  });

  it('accepts several fields at once', () => {
    expect(
      updateStoreBodySchema.parse({
        name: 'Acme',
        description: null,
        supportEmail: 'help@acme.com',
        themeJson: {},
        status: 'archived',
      }),
    ).toEqual({
      name: 'Acme',
      description: null,
      supportEmail: 'help@acme.com',
      themeJson: {},
      status: 'archived',
    });
  });
});
