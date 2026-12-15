import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import type { AppError } from '@veilcommerce/shared';

import {
  SINK_SECRET_MIN_LENGTH,
  consumeSinkToken,
  createInMemorySinkNonceRegistry,
  mintSinkToken,
  verifySinkToken,
} from './sink-token.js';

const SECRET = 'PLACEHOLDER_SINK_SECRET_32_CHARS_MIN_abcdef';
const OTHER_SECRET = 'PLACEHOLDER_OTHER_SINK_SECRET_32_CHARS_abcdef';
const KEY = 'stores/s/products/p/assets/a/v1/file.pdf';
const NOW = new Date('2026-12-14T12:00:00Z');
const LATER = new Date('2026-12-14T12:15:00Z');

function mint(overrides: Partial<Parameters<typeof mintSinkToken>[0]> = {}): string {
  return mintSinkToken(
    {
      key: KEY,
      maxBytes: 1_048_576,
      contentType: 'application/pdf',
      expiresAt: LATER,
      nonce: 'nonce-1',
      ...overrides,
    },
    SECRET,
  );
}

function codeOf(error: unknown): string {
  return (error as AppError).code;
}

function reasonOf(error: unknown): unknown {
  return (error as AppError).details?.['reason'];
}

describe('mintSinkToken', () => {
  it('round-trips the payload', () => {
    const payload = verifySinkToken(mint(), { secret: SECRET, now: NOW });
    expect(payload).toEqual({
      key: KEY,
      maxBytes: 1_048_576,
      contentType: 'application/pdf',
      expiresAt: LATER,
      nonce: 'nonce-1',
    });
  });

  it('is two base64url segments and carries no raw key', () => {
    const token = mint();
    expect(token.split('.')).toHaveLength(2);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(token).not.toContain(KEY);
  });

  it('generates a distinct nonce per intent when none is supplied', () => {
    const a = verifySinkToken(mint({ nonce: undefined }), { secret: SECRET, now: NOW });
    const b = verifySinkToken(mint({ nonce: undefined }), { secret: SECRET, now: NOW });
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.nonce).toMatch(/^[0-9a-f]{32}$/);
  });

  it('refuses a secret shorter than the configured minimum', () => {
    expect(() =>
      mintSinkToken(
        { key: KEY, maxBytes: 1, contentType: 'text/plain', expiresAt: LATER },
        'short',
      ),
    ).toThrowError(new RegExp(`at least ${SINK_SECRET_MIN_LENGTH} characters`));
  });

  it('refuses a non-positive ceiling', () => {
    for (const maxBytes of [0, -1, 1.5]) {
      expect(
        () =>
          mintSinkToken(
            { key: KEY, maxBytes, contentType: 'text/plain', expiresAt: LATER },
            SECRET,
          ),
        String(maxBytes),
      ).toThrowError(/maxBytes must be a positive integer/);
    }
  });
});

describe('verifySinkToken - forged tokens', () => {
  it('refuses a token signed with another secret', () => {
    try {
      verifySinkToken(mint(), { secret: OTHER_SECRET, now: NOW });
      expect.unreachable('expected a rejection');
    } catch (error) {
      expect(codeOf(error)).toBe('UNAUTHENTICATED');
      expect(reasonOf(error)).toBe('invalid_signature');
    }
  });

  it('refuses a payload tampered with to raise maxBytes, keeping the original signature', () => {
    const token = mint();
    const [, signature] = token.split('.');
    const tampered = Buffer.from(
      JSON.stringify({
        key: KEY,
        maxBytes: 1_000_000_000,
        contentType: 'application/pdf',
        expiresAt: LATER.toISOString(),
        nonce: 'nonce-1',
      }),
    ).toString('base64url');
    expect(() =>
      verifySinkToken(`${tampered}.${signature as string}`, { secret: SECRET, now: NOW }),
    ).toThrowError(/not valid/);
  });

  it('refuses a payload re-signed for a different object key with the wrong secret', () => {
    const payload = Buffer.from(
      JSON.stringify({
        key: 'stores/other/products/p/assets/a/v1/file.pdf',
        maxBytes: 10,
        contentType: 'application/pdf',
        expiresAt: LATER.toISOString(),
        nonce: 'n',
      }),
    ).toString('base64url');
    const forged = createHmac('sha256', OTHER_SECRET).update(payload).digest('base64url');
    expect(() =>
      verifySinkToken(`${payload}.${forged}`, { secret: SECRET, now: NOW }),
    ).toThrowError(/not valid/);
  });

  it('refuses malformed shapes without leaking which part failed', () => {
    for (const bad of ['', '.', 'abc', '.sig', 'payload.', 'a.b.c', `${'x'.repeat(5000)}.y`]) {
      try {
        verifySinkToken(bad, { secret: SECRET, now: NOW });
        expect.unreachable(`expected a rejection for ${JSON.stringify(bad)}`);
      } catch (error) {
        expect(codeOf(error), bad).toBe('UNAUTHENTICATED');
      }
    }
  });

  it('refuses a correctly signed payload that is not a valid token body', () => {
    for (const body of ['null', '[]', '{"key":1}', '{"key":"k","maxBytes":0}', 'not json']) {
      const payload = Buffer.from(body).toString('base64url');
      const signature = createHmac('sha256', SECRET).update(payload).digest('base64url');
      try {
        verifySinkToken(`${payload}.${signature}`, { secret: SECRET, now: NOW });
        expect.unreachable(`expected a rejection for ${body}`);
      } catch (error) {
        expect(reasonOf(error), body).toBe('malformed');
      }
    }
  });
});

describe('verifySinkToken - expiry', () => {
  it('refuses a token whose expiry has passed', () => {
    try {
      verifySinkToken(mint(), { secret: SECRET, now: new Date(LATER.getTime() + 1) });
      expect.unreachable('expected a rejection');
    } catch (error) {
      expect(codeOf(error)).toBe('UNAUTHENTICATED');
      expect(reasonOf(error)).toBe('expired');
    }
  });

  it('refuses a token exactly at its expiry instant', () => {
    expect(() => verifySinkToken(mint(), { secret: SECRET, now: LATER })).toThrowError(/expired/);
  });

  it('accepts one millisecond before expiry', () => {
    expect(
      verifySinkToken(mint(), { secret: SECRET, now: new Date(LATER.getTime() - 1) }).nonce,
    ).toBe('nonce-1');
  });
});

describe('consumeSinkToken - single use', () => {
  it('accepts the first PUT and refuses the replay', async () => {
    const nonces = createInMemorySinkNonceRegistry({ clock: () => NOW });
    const token = mint();
    await expect(
      consumeSinkToken(token, { secret: SECRET, nonces, now: NOW }),
    ).resolves.toMatchObject({ nonce: 'nonce-1' });
    try {
      await consumeSinkToken(token, { secret: SECRET, nonces, now: NOW });
      expect.unreachable('expected a replay rejection');
    } catch (error) {
      expect(codeOf(error)).toBe('CONFLICT');
      expect(reasonOf(error)).toBe('nonce_replayed');
    }
  });

  it('refuses a second, differently signed token that reuses the nonce', async () => {
    const nonces = createInMemorySinkNonceRegistry({ clock: () => NOW });
    await consumeSinkToken(mint(), { secret: SECRET, nonces, now: NOW });
    const sameNonceDifferentKey = mintSinkToken(
      {
        key: 'stores/s/products/p/assets/a/v2/file.pdf',
        maxBytes: 10,
        contentType: 'application/pdf',
        expiresAt: LATER,
        nonce: 'nonce-1',
      },
      SECRET,
    );
    await expect(
      consumeSinkToken(sameNonceDifferentKey, { secret: SECRET, nonces, now: NOW }),
    ).rejects.toThrowError(/already been used/);
  });

  it('checks the signature before the nonce, so a forged token cannot burn a real one', async () => {
    const nonces = createInMemorySinkNonceRegistry({ clock: () => NOW });
    await expect(
      consumeSinkToken(mint(), { secret: OTHER_SECRET, nonces, now: NOW }),
    ).rejects.toThrowError(/not valid/);
    expect(nonces.size).toBe(0);
    await expect(
      consumeSinkToken(mint(), { secret: SECRET, nonces, now: NOW }),
    ).resolves.toMatchObject({ nonce: 'nonce-1' });
  });

  it('forgets nonces whose tokens have expired, so the registry does not grow forever', async () => {
    let now = NOW;
    const nonces = createInMemorySinkNonceRegistry({ clock: () => now });
    await consumeSinkToken(mint(), { secret: SECRET, nonces, now });
    expect(nonces.size).toBe(1);
    now = new Date(LATER.getTime() + 1);
    // A fresh token prunes the expired entry; the expired one is refused by the expiry check anyway.
    await consumeSinkToken(
      mintSinkToken(
        {
          key: KEY,
          maxBytes: 10,
          contentType: 'application/pdf',
          expiresAt: new Date(now.getTime() + 60_000),
          nonce: 'nonce-2',
        },
        SECRET,
      ),
      { secret: SECRET, nonces, now },
    );
    expect(nonces.size).toBe(1);
  });
});
