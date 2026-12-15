import { describe, expect, it } from 'vitest';

import {
  ASSET_CONTENT_TYPES,
  ASSET_FILE_NAME_MAX_LENGTH,
  MAX_ASSET_BYTES,
  PRODUCT_ASSET_STATES,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
  PRODUCT_STATUSES,
  PRODUCT_TITLE_MAX_LENGTH,
  UPDATE_PRODUCT_FIELDS,
  assetUploadIntentBodySchema,
  createProductBodySchema,
  productAssetStateSchema,
  productDescriptionSchema,
  productPriceMinorSchema,
  productStatusSchema,
  productTitleSchema,
  updateProductBodySchema,
  type ProductAssetDto,
  type ProductDto,
  type PublicProductAssetDto,
  type PublicProductDto,
  type PublicProductSummaryDto,
} from './products.js';

/** A key that looks like a row identifier, a storage address or a byte digest. */
const ID_LIKE = /id$|^id|objectkey|contenthash|hash$/i;

describe('PRODUCT_STATUSES', () => {
  it('is draft | published | archived (same as the Postgres enum in packages/db)', () => {
    expect(PRODUCT_STATUSES).toEqual(['draft', 'published', 'archived']);
    expect(productStatusSchema.safeParse('published').success).toBe(true);
    for (const bad of ['live', 'deleted', 'Draft', '', 'pending']) {
      expect(productStatusSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe('PRODUCT_ASSET_STATES', () => {
  it('is pending | verified | quarantined (same as the Postgres enum asset_state)', () => {
    expect(PRODUCT_ASSET_STATES).toEqual(['pending', 'verified', 'quarantined']);
    expect(productAssetStateSchema.safeParse('quarantined').success).toBe(true);
    for (const bad of ['clean', 'scanned', 'Verified', 'draft', '']) {
      expect(productAssetStateSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe('productTitleSchema', () => {
  it('trims and bounds the title to 1..140 characters', () => {
    expect(productTitleSchema.parse('  Printable weekly planner  ')).toBe(
      'Printable weekly planner',
    );
    expect(productTitleSchema.safeParse('x'.repeat(PRODUCT_TITLE_MAX_LENGTH)).success).toBe(true);
    expect(productTitleSchema.safeParse('x'.repeat(PRODUCT_TITLE_MAX_LENGTH + 1)).success).toBe(
      false,
    );
    // Whitespace-only is empty once trimmed.
    for (const bad of ['', '   ', '\t\n']) {
      expect(productTitleSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('keeps markup verbatim instead of stripping it, because it is rendered as text', () => {
    expect(productTitleSchema.parse('  <b>Bold</b> & co  ')).toBe('<b>Bold</b> & co');
  });
});

describe('productDescriptionSchema', () => {
  it('trims, accepts an empty description and bounds it to 5000 characters', () => {
    expect(productDescriptionSchema.parse('  Hand-made prints.  ')).toBe('Hand-made prints.');
    expect(productDescriptionSchema.parse('')).toBe('');
    expect(
      productDescriptionSchema.safeParse('x'.repeat(PRODUCT_DESCRIPTION_MAX_LENGTH)).success,
    ).toBe(true);
    expect(
      productDescriptionSchema.safeParse('x'.repeat(PRODUCT_DESCRIPTION_MAX_LENGTH + 1)).success,
    ).toBe(false);
  });
});

describe('productPriceMinorSchema', () => {
  it('accepts integer minor units as a string, a number or a bigint', () => {
    expect(productPriceMinorSchema.parse('1999')).toBe(1999n);
    expect(productPriceMinorSchema.parse(1999)).toBe(1999n);
    expect(productPriceMinorSchema.parse(1999n)).toBe(1999n);
    // Free products are allowed.
    expect(productPriceMinorSchema.parse('0')).toBe(0n);
    // Exact well past 2^53.
    expect(productPriceMinorSchema.parse('900000000000000000')).toBe(900000000000000000n);
  });

  it('rejects floating point outright rather than rounding it', () => {
    for (const bad of ['5.00', '5.5', '0.1', 5.5, 0.1, '1e3', '1,00']) {
      expect(productPriceMinorSchema.safeParse(bad).success, String(bad)).toBe(false);
    }
  });

  it('rejects negative amounts, blanks and non-numeric strings', () => {
    for (const bad of ['-1', -1, -1n, '', '  ', 'abc', 'NaN', Number.NaN, null, undefined, {}]) {
      expect(productPriceMinorSchema.safeParse(bad).success, String(bad)).toBe(false);
    }
  });

  it('rejects amounts above the supported maximum', () => {
    expect(productPriceMinorSchema.safeParse('1000000000000000000').success).toBe(true);
    expect(productPriceMinorSchema.safeParse('1000000000000000001').success).toBe(false);
  });
});

describe('createProductBodySchema', () => {
  it('normalises the slug, trims text, defaults the description and parses the price', () => {
    expect(
      createProductBodySchema.parse({
        slug: ' Weekly-Planner ',
        title: '  Printable weekly planner ',
        priceMinor: '1999',
      }),
    ).toEqual({
      slug: 'weekly-planner',
      title: 'Printable weekly planner',
      description: '',
      priceMinor: 1999n,
    });
  });

  it('takes no currency: it comes from the scoped store, so the key is stripped', () => {
    const parsed = createProductBodySchema.parse({
      slug: 'weekly-planner',
      title: 'Planner',
      priceMinor: 0,
      currency: 'EUR',
      storeId: '123e4567-e89b-12d3-a456-426614174000',
    });
    expect(Object.keys(parsed).sort()).toEqual(['description', 'priceMinor', 'slug', 'title']);
  });

  it('allows reserved words in a product slug (slugs are unique per store, not globally)', () => {
    // `storeSlugSchema` refuses these; a product lives under /s/:storeSlug/products/:productSlug.
    for (const reserved of ['cart', 'checkout', 'api', 'admin']) {
      expect(
        createProductBodySchema.safeParse({ slug: reserved, title: 'x', priceMinor: '1' }).success,
        reserved,
      ).toBe(true);
    }
  });

  it('applies the shared slug rules, including the 3-character minimum', () => {
    for (const bad of ['ab', 'a_b', '-ab', 'ab-', 'a--b', 'Ünïcode', 'x'.repeat(64), '']) {
      expect(
        createProductBodySchema.safeParse({ slug: bad, title: 'x', priceMinor: '1' }).success,
        bad,
      ).toBe(false);
    }
  });

  it('requires slug, title and priceMinor', () => {
    expect(createProductBodySchema.safeParse({ title: 'x', priceMinor: '1' }).success).toBe(false);
    expect(createProductBodySchema.safeParse({ slug: 'planner', priceMinor: '1' }).success).toBe(
      false,
    );
    expect(createProductBodySchema.safeParse({ slug: 'planner', title: 'x' }).success).toBe(false);
  });
});

describe('updateProductBodySchema', () => {
  it('requires at least one field and pins the field order in the message', () => {
    const empty = updateProductBodySchema.safeParse({});
    expect(empty.success).toBe(false);
    if (!empty.success) {
      expect(empty.error.issues[0]?.message).toMatch(
        /at least one of title, description, priceMinor, slug, status is required/,
      );
    }
    // Explicit undefined does not count as a provided field.
    expect(updateProductBodySchema.safeParse({ title: undefined }).success).toBe(false);
    // Unknown keys are stripped, so they do not satisfy the rule either.
    expect(updateProductBodySchema.safeParse({ objectKey: 'stores/x/y' }).success).toBe(false);
    expect(UPDATE_PRODUCT_FIELDS).toEqual(['title', 'description', 'priceMinor', 'slug', 'status']);
  });

  it('accepts each field alone', () => {
    expect(updateProductBodySchema.parse({ title: ' New title ' })).toEqual({ title: 'New title' });
    expect(updateProductBodySchema.parse({ description: '' })).toEqual({ description: '' });
    expect(updateProductBodySchema.parse({ priceMinor: '2500' })).toEqual({ priceMinor: 2500n });
    expect(updateProductBodySchema.parse({ slug: 'New-Slug' })).toEqual({ slug: 'new-slug' });
    expect(updateProductBodySchema.parse({ status: 'archived' })).toEqual({ status: 'archived' });
  });

  it('rejects null for every field (nothing here is nullable) and invalid values', () => {
    for (const field of UPDATE_PRODUCT_FIELDS) {
      expect(updateProductBodySchema.safeParse({ [field]: null }).success, field).toBe(false);
    }
    expect(updateProductBodySchema.safeParse({ title: '' }).success).toBe(false);
    expect(updateProductBodySchema.safeParse({ priceMinor: '19.99' }).success).toBe(false);
    expect(updateProductBodySchema.safeParse({ slug: 'ab' }).success).toBe(false);
    expect(updateProductBodySchema.safeParse({ status: 'deleted' }).success).toBe(false);
  });

  it('accepts several fields at once', () => {
    expect(
      updateProductBodySchema.parse({
        title: 'Planner',
        description: 'A4, printable.',
        priceMinor: 0,
        status: 'published',
      }),
    ).toEqual({
      title: 'Planner',
      description: 'A4, printable.',
      priceMinor: 0n,
      status: 'published',
    });
  });
});

describe('ASSET_CONTENT_TYPES', () => {
  it('is exactly the nine types M2 design §3.5 can sniff a signature for', () => {
    expect(ASSET_CONTENT_TYPES).toEqual([
      'application/pdf',
      'application/zip',
      'application/epub+zip',
      'image/png',
      'image/jpeg',
      'audio/mpeg',
      'video/mp4',
      'text/plain',
      'text/markdown',
    ]);
  });
});

describe('assetUploadIntentBodySchema', () => {
  const valid = { fileName: 'weekly planner.pdf', contentType: 'application/pdf', sizeBytes: 2048 };

  it('keeps the merchant file name verbatim and normalises the content type case', () => {
    expect(assetUploadIntentBodySchema.parse(valid)).toEqual({
      fileName: 'weekly planner.pdf',
      contentType: 'application/pdf',
      sizeBytes: 2048,
    });
    expect(
      assetUploadIntentBodySchema.parse({ ...valid, contentType: ' APPLICATION/PDF ' }).contentType,
    ).toBe('application/pdf');
  });

  it('rejects any content type outside the allowlist, parameters included', () => {
    for (const bad of [
      'application/octet-stream',
      'application/x-msdownload',
      'image/gif',
      'image/svg+xml',
      'text/html',
      'application/pdf; charset=utf-8',
      'application/pdf,application/zip',
      '',
    ]) {
      expect(
        assetUploadIntentBodySchema.safeParse({ ...valid, contentType: bad }).success,
        bad,
      ).toBe(false);
    }
  });

  it('rejects file names with path separators, control characters or traversal names', () => {
    for (const bad of [
      '../../etc/passwd',
      'a/b.pdf',
      'a\\b.pdf',
      '.',
      '..',
      'bad\u0000.pdf',
      'bad\nname.pdf',
      '',
      '   ',
      'x'.repeat(ASSET_FILE_NAME_MAX_LENGTH + 1),
    ]) {
      expect(
        assetUploadIntentBodySchema.safeParse({ ...valid, fileName: bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
    expect(
      assetUploadIntentBodySchema.safeParse({
        ...valid,
        fileName: 'x'.repeat(ASSET_FILE_NAME_MAX_LENGTH),
      }).success,
    ).toBe(true);
  });

  it('bounds sizeBytes to 1..50 MiB and refuses non-integers and strings', () => {
    expect(assetUploadIntentBodySchema.safeParse({ ...valid, sizeBytes: 1 }).success).toBe(true);
    expect(
      assetUploadIntentBodySchema.safeParse({ ...valid, sizeBytes: MAX_ASSET_BYTES }).success,
    ).toBe(true);
    expect(MAX_ASSET_BYTES).toBe(52_428_800);
    for (const bad of [0, -1, 1.5, MAX_ASSET_BYTES + 1, '2048', null, Number.NaN, Infinity]) {
      expect(
        assetUploadIntentBodySchema.safeParse({ ...valid, sizeBytes: bad }).success,
        String(bad),
      ).toBe(false);
    }
  });

  it('requires all three fields', () => {
    for (const key of ['fileName', 'contentType', 'sizeBytes'] as const) {
      const { [key]: _omitted, ...rest } = valid;
      expect(assetUploadIntentBodySchema.safeParse(rest).success, key).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// DTO key sets. Each witness is `satisfies Record<keyof Dto, true>`, so removing a field from the
// interface, or adding one without listing it here, is a compile error; the runtime assertion then
// freezes the exact set. Adding an id-like field to a public DTO fails both.
// ---------------------------------------------------------------------------

const PRODUCT_DTO_KEYS = {
  id: true,
  storeId: true,
  slug: true,
  title: true,
  description: true,
  priceMinor: true,
  currency: true,
  status: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Record<keyof ProductDto, true>;

const PRODUCT_ASSET_DTO_KEYS = {
  id: true,
  productId: true,
  version: true,
  state: true,
  fileName: true,
  contentType: true,
  sizeBytes: true,
  contentHash: true,
  quarantineReason: true,
  intentExpiresAt: true,
  verifiedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Record<keyof ProductAssetDto, true>;

const PUBLIC_PRODUCT_DTO_KEYS = {
  slug: true,
  title: true,
  description: true,
  priceMinor: true,
  currency: true,
  assets: true,
} as const satisfies Record<keyof PublicProductDto, true>;

const PUBLIC_PRODUCT_ASSET_DTO_KEYS = {
  fileName: true,
  sizeBytes: true,
  contentType: true,
} as const satisfies Record<keyof PublicProductAssetDto, true>;

const PUBLIC_PRODUCT_SUMMARY_DTO_KEYS = {
  slug: true,
  title: true,
  priceMinor: true,
  currency: true,
} as const satisfies Record<keyof PublicProductSummaryDto, true>;

describe('product DTO shapes', () => {
  it('ProductDto is the merchant projection and never carries the object key', () => {
    expect(Object.keys(PRODUCT_DTO_KEYS)).toEqual([
      'id',
      'storeId',
      'slug',
      'title',
      'description',
      'priceMinor',
      'currency',
      'status',
      'publishedAt',
      'createdAt',
      'updatedAt',
    ]);
  });

  it('ProductAssetDto carries verification metadata but never object_key', () => {
    expect(Object.keys(PRODUCT_ASSET_DTO_KEYS)).toEqual([
      'id',
      'productId',
      'version',
      'state',
      'fileName',
      'contentType',
      'sizeBytes',
      'contentHash',
      'quarantineReason',
      'intentExpiresAt',
      'verifiedAt',
      'createdAt',
      'updatedAt',
    ]);
    expect(Object.keys(PRODUCT_ASSET_DTO_KEYS)).not.toContain('objectKey');
  });

  it('PublicProductDto is exactly slug, title, description, priceMinor, currency, assets', () => {
    expect(Object.keys(PUBLIC_PRODUCT_DTO_KEYS)).toEqual([
      'slug',
      'title',
      'description',
      'priceMinor',
      'currency',
      'assets',
    ]);
  });

  it('PublicProductAssetDto is exactly fileName, sizeBytes, contentType', () => {
    expect(Object.keys(PUBLIC_PRODUCT_ASSET_DTO_KEYS)).toEqual([
      'fileName',
      'sizeBytes',
      'contentType',
    ]);
  });

  it('PublicProductSummaryDto is exactly slug, title, priceMinor, currency', () => {
    expect(Object.keys(PUBLIC_PRODUCT_SUMMARY_DTO_KEYS)).toEqual([
      'slug',
      'title',
      'priceMinor',
      'currency',
    ]);
  });

  it('no public DTO carries an id, an object key or a content hash', () => {
    const publicKeys = [
      ...Object.keys(PUBLIC_PRODUCT_DTO_KEYS),
      ...Object.keys(PUBLIC_PRODUCT_ASSET_DTO_KEYS),
      ...Object.keys(PUBLIC_PRODUCT_SUMMARY_DTO_KEYS),
    ];
    for (const key of publicKeys) {
      expect(ID_LIKE.test(key), key).toBe(false);
    }
    for (const forbidden of [
      'id',
      'storeId',
      'productId',
      'assetId',
      'objectKey',
      'contentHash',
      'version',
      'state',
    ]) {
      expect(publicKeys, forbidden).not.toContain(forbidden);
    }
  });
});
