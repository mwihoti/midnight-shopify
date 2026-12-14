import { describe, expect, it } from 'vitest';

import {
  DUMMY_HASH,
  hashPassword,
  parseStoredHash,
  SCRYPT_KEY_LENGTH,
  SCRYPT_N,
  SCRYPT_P,
  SCRYPT_R,
  SCRYPT_SALT_LENGTH,
  verifyPassword,
} from './passwords.js';

describe('hashPassword / verifyPassword (scrypt)', () => {
  it('produces the documented format with the M1 parameters and a fresh salt each time', async () => {
    const first = await hashPassword('correct horse battery staple');
    const second = await hashPassword('correct horse battery staple');
    expect(first).not.toBe(second);

    const parsed = parseStoredHash(first);
    expect(parsed).toBeDefined();
    expect(parsed?.N).toBe(SCRYPT_N);
    expect(parsed?.r).toBe(SCRYPT_R);
    expect(parsed?.p).toBe(SCRYPT_P);
    expect(parsed?.salt.length).toBe(SCRYPT_SALT_LENGTH);
    expect(parsed?.hash.length).toBe(SCRYPT_KEY_LENGTH);
    expect(first).toMatch(/^scrypt\$32768\$8\$1\$[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*$/);
  });

  it('verifies the right password and refuses a wrong one', async () => {
    const stored = await hashPassword(' leading space is part of the secret');
    await expect(verifyPassword(' leading space is part of the secret', stored)).resolves.toBe(
      true,
    );
    await expect(verifyPassword('leading space is part of the secret', stored)).resolves.toBe(
      false,
    );
    await expect(verifyPassword('', stored)).resolves.toBe(false);
  });

  it('returns false (never throws) for malformed stored hashes', async () => {
    for (const malformed of [
      '',
      'plaintext',
      'scrypt$32768$8$1$onlyfive',
      'bcrypt$10$abc$def$ghi$jkl',
      'scrypt$12345$8$1$c2FsdA==$aGFzaA==', // N not a power of two
      'scrypt$32768$8$1$not*base64$aGFzaA==',
      'scrypt$32768$8$1$$',
    ]) {
      await expect(verifyPassword('whatever', malformed)).resolves.toBe(false);
      expect(parseStoredHash(malformed)).toBeUndefined();
    }
  });

  it('DUMMY_HASH is a well-formed hash with the M1 parameters that never verifies', async () => {
    const parsed = parseStoredHash(DUMMY_HASH);
    expect(parsed).toMatchObject({ N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
    expect(parsed?.salt.length).toBe(SCRYPT_SALT_LENGTH);
    expect(parsed?.hash.length).toBe(SCRYPT_KEY_LENGTH);
    await expect(verifyPassword('', DUMMY_HASH)).resolves.toBe(false);
    await expect(verifyPassword('password12', DUMMY_HASH)).resolves.toBe(false);
  });
});
