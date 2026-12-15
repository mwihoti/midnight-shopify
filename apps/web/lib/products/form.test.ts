import { createProductBodySchema, updateProductBodySchema } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  canEditProductSlug,
  readProductForm,
  remapProductFieldErrors,
  suggestProductSlug,
  toCreateProductBody,
  toUpdateProductBody,
} from './form';

function form(entries: Record<string, string | File>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

const VALUES = {
  title: 'Field Guide',
  slug: 'field-guide',
  description: 'A guide.',
  price: '9.99',
};

describe('readProductForm', () => {
  it('reads the four inputs the product forms carry', () => {
    expect(
      readProductForm(
        form({
          title: 'Field Guide',
          slug: 'field-guide',
          description: 'A guide.',
          price: '9.99',
        }),
      ),
    ).toEqual(VALUES);
  });

  it('reads a missing field as the empty string', () => {
    expect(readProductForm(form({}))).toEqual({
      title: '',
      slug: '',
      description: '',
      price: '',
    });
  });

  it('cannot read a File, which is why the upload is a client component', () => {
    const data = form({});
    data.append('title', new File(['x'], 'x.pdf', { type: 'application/pdf' }));
    expect(readProductForm(data).title).toBe('');
  });
});

describe('suggestProductSlug', () => {
  it('suggests the slugified title', () => {
    expect(suggestProductSlug('Field Guide')).toBe('field-guide');
    expect(suggestProductSlug('  The  Midnight   Handbook! ')).toBe('the-midnight-handbook');
  });

  it('returns "" when the suggestion is shorter than the 3-character minimum', () => {
    // `slugify('Go')` is a valid slug string but fails `productSlugSchema`; the form must handle
    // that rather than submit something the API refuses.
    expect(suggestProductSlug('Go')).toBe('');
    expect(suggestProductSlug('A')).toBe('');
  });

  it('returns "" for a title with nothing slug-able in it', () => {
    expect(suggestProductSlug('***')).toBe('');
    expect(suggestProductSlug('')).toBe('');
  });
});

describe('canEditProductSlug', () => {
  it('keys on the first publication, not on the status', () => {
    expect(canEditProductSlug({ publishedAt: null })).toBe(true);
    expect(canEditProductSlug({ publishedAt: '2026-12-14T00:00:00.000Z' })).toBe(false);
  });
});

describe('toCreateProductBody', () => {
  it('produces a body the shared create schema accepts', () => {
    const mapped = toCreateProductBody(VALUES, { currency: 'USD' });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.body).toEqual({
      slug: 'field-guide',
      title: 'Field Guide',
      description: 'A guide.',
      priceMinor: '999',
    });
    expect(createProductBodySchema.safeParse(mapped.body).success).toBe(true);
  });

  it('never sends a currency: the API takes it from the store', () => {
    const mapped = toCreateProductBody(VALUES, { currency: 'USD' });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect('currency' in mapped.body).toBe(false);
  });

  it('trims the slug a merchant pasted with spaces', () => {
    const mapped = toCreateProductBody({ ...VALUES, slug: '  field-guide  ' }, { currency: 'USD' });
    expect(mapped.ok && mapped.body.slug).toBe('field-guide');
  });

  it('reports a bad price as a field error on the FORM field name', () => {
    const mapped = toCreateProductBody({ ...VALUES, price: 'free' }, { currency: 'USD' });
    expect(mapped.ok).toBe(false);
    if (mapped.ok) return;
    expect(Object.keys(mapped.fieldErrors)).toEqual(['price']);
  });

  it('refuses excess precision for the store currency rather than rounding', () => {
    const mapped = toCreateProductBody({ ...VALUES, price: '9.999' }, { currency: 'USD' });
    expect(mapped.ok).toBe(false);
  });

  it('keeps an empty description, which the schema defaults to ""', () => {
    const mapped = toCreateProductBody({ ...VALUES, description: '' }, { currency: 'USD' });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(createProductBodySchema.parse(mapped.body).description).toBe('');
  });
});

describe('toUpdateProductBody', () => {
  it('includes the slug only while the product has never been published', () => {
    const editable = toUpdateProductBody(VALUES, { currency: 'USD', slugEditable: true });
    expect(editable.ok && 'slug' in editable.body).toBe(true);

    const locked = toUpdateProductBody(VALUES, { currency: 'USD', slugEditable: false });
    expect(locked.ok && 'slug' in locked.body).toBe(false);
  });

  it('omits an empty slug even when editing is allowed', () => {
    const mapped = toUpdateProductBody(
      { ...VALUES, slug: '   ' },
      {
        currency: 'USD',
        slugEditable: true,
      },
    );
    expect(mapped.ok && 'slug' in mapped.body).toBe(false);
  });

  it('never carries a status: a lifecycle move has its own action', () => {
    const mapped = toUpdateProductBody(VALUES, { currency: 'USD', slugEditable: true });
    expect(mapped.ok && 'status' in mapped.body).toBe(false);
  });

  it('produces a body the shared update schema accepts', () => {
    const mapped = toUpdateProductBody(VALUES, { currency: 'USD', slugEditable: true });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(updateProductBodySchema.safeParse(mapped.body).success).toBe(true);
  });

  it('reports a bad price as a field error', () => {
    const mapped = toUpdateProductBody(
      { ...VALUES, price: '' },
      {
        currency: 'USD',
        slugEditable: true,
      },
    );
    expect(mapped.ok).toBe(false);
    if (mapped.ok) return;
    expect(mapped.fieldErrors['price']).toBeTruthy();
  });
});

describe('remapProductFieldErrors', () => {
  it('rewrites the API token priceMinor onto the form field price', () => {
    expect(remapProductFieldErrors({ priceMinor: 'must be an integer' })).toEqual({
      price: 'must be an integer',
    });
  });

  it('keeps an existing price error and still drops the API token', () => {
    expect(remapProductFieldErrors({ price: 'mine', priceMinor: 'theirs' })).toEqual({
      price: 'mine',
    });
  });

  it('leaves every other field alone', () => {
    expect(remapProductFieldErrors({ slug: 'taken', title: 'too long' })).toEqual({
      slug: 'taken',
      title: 'too long',
    });
  });
});
