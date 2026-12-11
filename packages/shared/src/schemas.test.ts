import { describe, expect, it } from 'vitest';

import {
  RESERVED_SLUGS,
  currencyCodeSchema,
  emailSchema,
  idempotencyKeySchema,
  paginationSchema,
  productSlugSchema,
  slugSchema,
  slugify,
  storeSlugSchema,
  uuidSchema,
} from './schemas.js';

describe('uuidSchema', () => {
  it('accepts and lowercases UUIDs', () => {
    expect(uuidSchema.parse('123E4567-E89B-12D3-A456-426614174000')).toBe(
      '123e4567-e89b-12d3-a456-426614174000',
    );
  });
  it('rejects non-UUIDs', () => {
    expect(uuidSchema.safeParse('not-a-uuid').success).toBe(false);
    expect(uuidSchema.safeParse('12345').success).toBe(false);
  });
});

describe('slug schemas', () => {
  it('accepts well-formed slugs and normalises case/whitespace', () => {
    expect(slugSchema.parse(' My-Store-1 ')).toBe('my-store-1');
    expect(slugSchema.parse('abc')).toBe('abc');
  });

  it('rejects bad shapes', () => {
    for (const bad of ['ab', '-abc', 'abc-', 'a--b', 'a_b', 'a b', 'ümlaut', 'a'.repeat(64)]) {
      expect(slugSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('store slugs refuse reserved platform paths; product slugs do not', () => {
    for (const reserved of ['admin', 'api', 'dashboard', 'www', 'login']) {
      expect(RESERVED_SLUGS.has(reserved)).toBe(true);
      expect(storeSlugSchema.safeParse(reserved).success).toBe(false);
      expect(productSlugSchema.safeParse(reserved).success).toBe(true);
    }
    expect(storeSlugSchema.parse('acme-prints')).toBe('acme-prints');
  });

  it('slugify produces valid slugs from free text', () => {
    expect(slugify('  Acme Prints & Co! ')).toBe('acme-prints-co');
    expect(slugify('Café Déjà Vu')).toBe('cafe-deja-vu');
    expect(slugSchema.safeParse(slugify('Hello, World')).success).toBe(true);
    expect(slugify('x'.repeat(100))).toHaveLength(63);
  });
});

describe('emailSchema', () => {
  it('normalises and validates', () => {
    expect(emailSchema.parse(' Buyer@Example.COM ')).toBe('buyer@example.com');
    expect(emailSchema.safeParse('nope').success).toBe(false);
  });
});

describe('currencyCodeSchema', () => {
  it('accepts three uppercase letters, normalising case', () => {
    expect(currencyCodeSchema.parse('usd')).toBe('USD');
    expect(currencyCodeSchema.safeParse('US').success).toBe(false);
    expect(currencyCodeSchema.safeParse('USDC').success).toBe(false);
    expect(currencyCodeSchema.safeParse('U$D').success).toBe(false);
  });
});

describe('misc primitives', () => {
  it('idempotency keys and pagination defaults', () => {
    expect(idempotencyKeySchema.safeParse('order:abc-123').success).toBe(true);
    expect(idempotencyKeySchema.safeParse('short').success).toBe(false);
    expect(paginationSchema.parse({})).toEqual({ limit: 25 });
    expect(paginationSchema.parse({ limit: '10', cursor: 'abc' })).toEqual({
      limit: 10,
      cursor: 'abc',
    });
    expect(paginationSchema.safeParse({ limit: 1000 }).success).toBe(false);
  });
});
