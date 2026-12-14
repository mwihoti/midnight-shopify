import { describe, expect, it } from 'vitest';

import {
  MEMBERSHIP_ROLES,
  ORG_NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  loginBodySchema,
  membershipRoleSchema,
  passwordSchema,
  registerBodySchema,
} from './accounts.js';

const PASSWORD = 'correct horse battery';

describe('registerBodySchema', () => {
  it('accepts a valid body and normalises email and orgName', () => {
    const parsed = registerBodySchema.parse({
      email: ' Merchant@Example.COM ',
      password: PASSWORD,
      orgName: '  Acme Prints  ',
    });
    expect(parsed).toEqual({
      email: 'merchant@example.com',
      password: PASSWORD,
      orgName: 'Acme Prints',
    });
  });

  it('leaves orgName optional (the API defaults it from the email local part)', () => {
    const parsed = registerBodySchema.parse({ email: 'a@example.com', password: PASSWORD });
    expect(parsed.orgName).toBeUndefined();
    expect('orgName' in parsed).toBe(false);
  });

  it('never trims or lowercases the password', () => {
    const parsed = registerBodySchema.parse({ email: 'a@example.com', password: ' Pa55word!  ' });
    expect(parsed.password).toBe(' Pa55word!  ');
  });

  it('bounds the password to 10..256 characters', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(10);
    expect(PASSWORD_MAX_LENGTH).toBe(256);
    expect(passwordSchema.safeParse('a'.repeat(9)).success).toBe(false);
    expect(passwordSchema.safeParse('a'.repeat(10)).success).toBe(true);
    expect(passwordSchema.safeParse('a'.repeat(256)).success).toBe(true);
    expect(passwordSchema.safeParse('a'.repeat(257)).success).toBe(false);
    const result = registerBodySchema.safeParse({ email: 'a@example.com', password: 'short' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path.join('.'))).toEqual(['password']);
      expect(result.error.issues[0]?.message).toContain('at least 10');
    }
  });

  it('rejects a bad email, a blank or over-long orgName and a missing password', () => {
    expect(registerBodySchema.safeParse({ email: 'nope', password: PASSWORD }).success).toBe(false);
    expect(
      registerBodySchema.safeParse({ email: 'a@example.com', password: PASSWORD, orgName: '   ' })
        .success,
    ).toBe(false);
    expect(
      registerBodySchema.safeParse({
        email: 'a@example.com',
        password: PASSWORD,
        orgName: 'x'.repeat(ORG_NAME_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      registerBodySchema.safeParse({
        email: 'a@example.com',
        password: PASSWORD,
        orgName: 'x'.repeat(ORG_NAME_MAX_LENGTH),
      }).success,
    ).toBe(true);
    expect(registerBodySchema.safeParse({ email: 'a@example.com' }).success).toBe(false);
  });

  it('strips unknown keys rather than failing (clients may send extra form fields)', () => {
    const parsed = registerBodySchema.parse({
      email: 'a@example.com',
      password: PASSWORD,
      remember: 'on',
    });
    expect(parsed).not.toHaveProperty('remember');
  });
});

describe('loginBodySchema', () => {
  it('normalises the email and requires a non-empty password of at most 256 chars', () => {
    expect(loginBodySchema.parse({ email: ' A@Example.com', password: 'x' })).toEqual({
      email: 'a@example.com',
      password: 'x',
    });
    expect(loginBodySchema.safeParse({ email: 'a@example.com', password: '' }).success).toBe(false);
    expect(
      loginBodySchema.safeParse({ email: 'a@example.com', password: 'x'.repeat(257) }).success,
    ).toBe(false);
    expect(loginBodySchema.safeParse({ email: 'not-an-email', password: 'x' }).success).toBe(false);
  });

  it('does not apply the registration minimum (an old short password must still reach the dummy scrypt path)', () => {
    expect(loginBodySchema.safeParse({ email: 'a@example.com', password: 'short' }).success).toBe(
      true,
    );
  });
});

describe('membership roles', () => {
  it('lists owner, admin and member (same as the Postgres enum in packages/db)', () => {
    expect(MEMBERSHIP_ROLES).toEqual(['owner', 'admin', 'member']);
    expect(membershipRoleSchema.safeParse('admin').success).toBe(true);
    expect(membershipRoleSchema.safeParse('superuser').success).toBe(false);
  });
});
