import { createStoreBodySchema, updateStoreBodySchema } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  ACCENT_COLOR_ERROR,
  canEditSlug,
  normalizeAccentColor,
  readCreateStoreForm,
  readStoreSettingsForm,
  toCreateStoreBody,
  toUpdateStoreBody,
} from './form';

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

describe('normalizeAccentColor', () => {
  it('normalises to lowercase #rrggbb and expands shorthand', () => {
    expect(normalizeAccentColor('#2563EB')).toEqual({ ok: true, value: '#2563eb' });
    expect(normalizeAccentColor(' 2563eb ')).toEqual({ ok: true, value: '#2563eb' });
    expect(normalizeAccentColor('#25e')).toEqual({ ok: true, value: '#2255ee' });
    expect(normalizeAccentColor('abc')).toEqual({ ok: true, value: '#aabbcc' });
  });

  it('treats empty as "no accent colour"', () => {
    expect(normalizeAccentColor('')).toEqual({ ok: true, value: undefined });
    expect(normalizeAccentColor('   ')).toEqual({ ok: true, value: undefined });
  });

  it('rejects anything that is not a hex colour', () => {
    for (const bad of ['red', '#12345', '#1234567', '#ggg', 'rgb(1,2,3)', '#', '##abcdef']) {
      expect(normalizeAccentColor(bad)).toEqual({ ok: false, message: ACCENT_COLOR_ERROR });
    }
  });
});

describe('new store form', () => {
  it('reads the three fields and lets an empty currency default to USD', () => {
    const values = readCreateStoreForm(form({ name: 'Acme Prints', slug: 'acme-prints' }));
    expect(values).toEqual({ name: 'Acme Prints', slug: 'acme-prints', currency: '' });
    const body = toCreateStoreBody(values);
    expect(body).toEqual({ name: 'Acme Prints', slug: 'acme-prints' });
    expect(createStoreBodySchema.parse(body)).toEqual({
      name: 'Acme Prints',
      slug: 'acme-prints',
      currency: 'USD',
    });
  });

  it('passes a chosen currency through', () => {
    const body = toCreateStoreBody({ name: 'Acme', slug: 'acme', currency: 'kes' });
    expect(body.currency).toBe('kes');
    expect(createStoreBodySchema.parse(body).currency).toBe('KES');
  });

  it('leaves validation to the shared schema (reserved slug, empty name)', () => {
    const parsed = createStoreBodySchema.safeParse(
      toCreateStoreBody({ name: '', slug: 'admin', currency: '' }),
    );
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues.map((i) => String(i.path[0])).sort()).toEqual(['name', 'slug']);
  });
});

describe('settings form', () => {
  const full = form({
    name: 'Acme Prints',
    description: 'Posters and zines.',
    supportEmail: 'help@acme.example',
    accentColor: '#2563EB',
    slug: 'acme-prints',
  });

  it('reads every field as a string', () => {
    expect(readStoreSettingsForm(full)).toEqual({
      name: 'Acme Prints',
      description: 'Posters and zines.',
      supportEmail: 'help@acme.example',
      accentColor: '#2563EB',
      slug: 'acme-prints',
    });
    expect(readStoreSettingsForm(new FormData())).toEqual({
      name: '',
      description: '',
      supportEmail: '',
      accentColor: '',
      slug: '',
    });
  });

  it('builds a full PATCH body for a draft (slug included, colour normalised)', () => {
    const result = toUpdateStoreBody(readStoreSettingsForm(full), { slugEditable: true });
    expect(result).toEqual({
      ok: true,
      body: {
        name: 'Acme Prints',
        description: 'Posters and zines.',
        supportEmail: 'help@acme.example',
        themeJson: { accentColor: '#2563eb' },
        slug: 'acme-prints',
      },
    });
    if (!result.ok) return;
    expect(updateStoreBodySchema.safeParse(result.body).success).toBe(true);
  });

  it('maps empty strings to null and an empty colour to an empty theme', () => {
    const result = toUpdateStoreBody(
      { name: 'Acme', description: '  ', supportEmail: '', accentColor: '', slug: 'acme' },
      { slugEditable: true },
    );
    expect(result).toEqual({
      ok: true,
      body: {
        name: 'Acme',
        description: null,
        supportEmail: null,
        themeJson: {},
        slug: 'acme',
      },
    });
  });

  it('never sends the slug once the store has been published (slug lock rule)', () => {
    const result = toUpdateStoreBody(readStoreSettingsForm(full), { slugEditable: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect('slug' in result.body).toBe(false);
  });

  it('keys the slug lock on publishedAt, not on status', () => {
    expect(canEditSlug({ publishedAt: null })).toBe(true);
    expect(canEditSlug({ publishedAt: '2026-12-14T10:00:00.000Z' })).toBe(false);
  });

  it('keeps the address locked for a store that was published and then unpublished', () => {
    // Status reads `draft` again, but the API refuses a slug change (409, reason
    // 'published_before'), so the form must not offer one.
    const unpublished = { status: 'draft', publishedAt: '2026-12-01T09:30:00.000Z' };
    expect(canEditSlug(unpublished)).toBe(false);
  });

  it('omits an empty slug even for drafts (the field keeps its current value)', () => {
    const result = toUpdateStoreBody(
      { name: 'Acme', description: '', supportEmail: '', accentColor: '', slug: '' },
      { slugEditable: true },
    );
    expect(result.ok && 'slug' in result.body).toBe(false);
  });

  it('reports an invalid colour on the form field name, not the API token name', () => {
    const result = toUpdateStoreBody(
      { name: 'Acme', description: '', supportEmail: '', accentColor: 'blue', slug: '' },
      { slugEditable: true },
    );
    expect(result).toEqual({ ok: false, fieldErrors: { accentColor: ACCENT_COLOR_ERROR } });
  });
});
