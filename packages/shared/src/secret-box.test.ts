import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { decodeSecretBoxKey, hmacHex, openSecret, sealSecret } from './secret-box.js';

const KEY = randomBytes(32).toString('hex');
const OTHER_KEY = randomBytes(32).toString('hex');

describe('sealSecret / openSecret', () => {
  it('round-trips arbitrary text', () => {
    for (const plaintext of ['', 'a', 'sk_test_abc123', '🔐 unicode and spaces \n\t']) {
      expect(openSecret(sealSecret(plaintext, KEY), KEY)).toBe(plaintext);
    }
  });

  it('never produces the same envelope twice for the same plaintext', () => {
    const a = sealSecret('same input', KEY);
    const b = sealSecret('same input', KEY);
    expect(a).not.toBe(b);
    expect(openSecret(a, KEY)).toBe('same input');
    expect(openSecret(b, KEY)).toBe('same input');
  });

  it('is self-describing: starts with the version tag', () => {
    expect(sealSecret('x', KEY).startsWith('v1.')).toBe(true);
  });

  it('refuses to open with the wrong key', () => {
    const sealed = sealSecret('top secret', KEY);
    expect(() => openSecret(sealed, OTHER_KEY)).toThrow(/could not be opened/);
  });

  it('refuses a tampered ciphertext (authentication, not just confidentiality)', () => {
    const sealed = sealSecret('top secret', KEY);
    const parts = sealed.split('.');
    // Flip every bit of the FIRST ciphertext byte, not the last base64url character: base64
    // groups 3 bytes into 4 characters, so when the ciphertext length is not a multiple of 3 the
    // final character carries unused padding bits that `Buffer.from(..., 'base64url')` silently
    // ignores on decode - flipping only those bits (as flipping the last character sometimes does)
    // can leave the decoded bytes unchanged, making this test flaky. Byte 0 is always fully inside
