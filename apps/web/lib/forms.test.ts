import { registerBodySchema } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  INITIAL_FORM_STATE,
  apiFieldErrors,
  errorState,
  fieldNameFromIssuePath,
  formString,
  genericErrorMessage,
  hasFieldErrors,
  zodFieldErrors,
} from './forms';

describe('form state helpers', () => {
  it('reads string fields only', () => {
    const data = new FormData();
    data.set('email', 'a@example.com');
    data.set('file', new Blob(['x']));
    expect(formString(data, 'email')).toBe('a@example.com');
    expect(formString(data, 'file')).toBe('');
    expect(formString(data, 'missing')).toBe('');
  });

  it('builds an error state with defaults', () => {
    expect(INITIAL_FORM_STATE).toEqual({ status: 'idle', fieldErrors: {}, values: {} });
    expect(errorState({ message: 'nope' })).toEqual({
      status: 'error',
      message: 'nope',
      fieldErrors: {},
      values: {},
    });
    expect(hasFieldErrors({})).toBe(false);
    expect(hasFieldErrors({ email: 'x' })).toBe(true);
  });

  it('maps zod issues to the first message per field', () => {
    const parsed = registerBodySchema.safeParse({ email: 'nope', password: 'short', orgName: '' });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const errors = zodFieldErrors(parsed.error);
    expect(Object.keys(errors).sort()).toEqual(['email', 'orgName', 'password']);
    expect(errors['password']).toMatch(/at least 10 characters/);
  });

  it('normalises issue paths from both API validation shapes', () => {
    expect(fieldNameFromIssuePath('/slug')).toBe('slug');
    expect(fieldNameFromIssuePath('slug')).toBe('slug');
    expect(fieldNameFromIssuePath('themeJson.accentColor')).toBe('themeJson');
    expect(fieldNameFromIssuePath('/themeJson/accentColor')).toBe('themeJson');
    expect(fieldNameFromIssuePath('')).toBe('(root)');
    expect(fieldNameFromIssuePath('(root)')).toBe('(root)');
  });

  it('extracts field errors from VALIDATION_FAILED issues and from details.field conflicts', () => {
    expect(
      apiFieldErrors({
        code: 'VALIDATION_FAILED',
        message: 'Request failed validation',
        details: {
          issues: [
            { path: '/slug', message: 'reserved slug' },
            { path: '/slug', message: 'second message is ignored' },
            { path: '/name', message: 'too long' },
            { nonsense: true },
          ],
        },
      }),
    ).toEqual({ slug: 'reserved slug', name: 'too long' });

    expect(
      apiFieldErrors({
        code: 'CONFLICT',
        message: 'email is already taken',
        details: { field: 'email' },
      }),
    ).toEqual({ email: 'email is already taken' });

    expect(
      apiFieldErrors({
        code: 'INVALID_STATE_TRANSITION',
        message: 'slug can only change while draft',
        details: { field: 'slug', status: 'published' },
      }),
    ).toEqual({ slug: 'slug can only change while draft' });

    expect(
      apiFieldErrors({ code: 'UNAUTHENTICATED', message: 'Invalid email or password' }),
    ).toEqual({});
  });

  it('phrases generic failures without leaking internals', () => {
    const base = { message: 'boom', requestId: 'r1' };
    expect(genericErrorMessage(429, { ...base, code: 'RATE_LIMITED' })).toMatch(
      /Too many attempts/,
    );
    expect(genericErrorMessage(503, { ...base, code: 'UPSTREAM_UNAVAILABLE' })).toMatch(
      /unavailable/,
    );
    expect(genericErrorMessage(403, { ...base, code: 'FORBIDDEN' })).toMatch(/permission/);
    expect(genericErrorMessage(500, { ...base, code: 'INTERNAL' })).toBe(
      'Something went wrong on our side (request r1).',
    );
    expect(
      genericErrorMessage(401, {
        ...base,
        code: 'UNAUTHENTICATED',
        message: 'Invalid email or password',
      }),
    ).toBe('Invalid email or password (request r1)');
  });
});
