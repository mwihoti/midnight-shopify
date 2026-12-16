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
    // the first complete group, so XOR-ing it always changes the decoded ciphertext.
    const ciphertext = Buffer.from(parts[2]!, 'base64url');
    ciphertext[0] = ciphertext[0]! ^ 0xff;
    const tampered = [parts[0], parts[1], ciphertext.toString('base64url'), parts[3]].join('.');
    expect(() => openSecret(tampered, KEY)).toThrow(/could not be opened/);
  });

  it('refuses a truncated or malformed envelope', () => {
    for (const bad of ['', 'v1.only-two.parts', 'v2.a.b.c', 'not-an-envelope-at-all']) {
      expect(() => openSecret(bad, KEY)).toThrow(/recognised version|opened/);
    }
  });

  it('refuses a key that does not decode to exactly 32 bytes', () => {
    // node:crypto's `Buffer.from(x, 'hex')` does not throw on invalid hex; it stops decoding at
    // the first bad character, so 'zz'.repeat(32) decodes to a zero-length buffer. Either way the
    // length check is what actually guards this function.
    expect(() => decodeSecretBoxKey('00')).toThrow(/32 bytes/);
    expect(() => decodeSecretBoxKey('zz'.repeat(32))).toThrow(/32 bytes/);
    expect(() => sealSecret('x', 'tooshort')).toThrow(/32 bytes/);
  });
});

describe('hmacHex', () => {
  it('is deterministic for the same value and key', () => {
    expect(hmacHex('buyer@example.com', KEY)).toBe(hmacHex('buyer@example.com', KEY));
  });

  it('differs for a different key, so a blind index cannot be correlated across deployments', () => {
    expect(hmacHex('buyer@example.com', KEY)).not.toBe(hmacHex('buyer@example.com', OTHER_KEY));
  });

  it('differs for a different value', () => {
    expect(hmacHex('a@example.com', KEY)).not.toBe(hmacHex('b@example.com', KEY));
  });

  it('is lower-case hex, 64 characters (SHA-256)', () => {
    expect(hmacHex('x', KEY)).toMatch(/^[0-9a-f]{64}$/);
  });
});
