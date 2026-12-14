import { createHash } from 'node:crypto';

import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testEnv } from '../test-env.js';
import {
  clearSession,
  generateSessionToken,
  hashToken,
  issueSession,
  looksLikeSessionToken,
  SESSION_COOKIE,
  sessionCookieSettings,
} from './session.js';

/** Parse one Set-Cookie header into name/value plus lower-cased attribute map. */
function parseSetCookie(header: string) {
  const [pair, ...attributes] = header.split(';').map((part) => part.trim());
  const [name, value] = (pair ?? '').split('=');
  const attrs: Record<string, string | true> = {};
  for (const attribute of attributes) {
    const [key, val] = attribute.split('=');
    attrs[(key ?? '').toLowerCase()] = val === undefined ? true : val;
  }
  return { name, value, attrs };
}

describe('session tokens', () => {
  it('generates 32 random bytes as 43-char base64url and hashes them with hex SHA-256', () => {
    const token = generateSessionToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(generateSessionToken()).not.toBe(token);
    expect(hashToken(token)).toBe(createHash('sha256').update(token).digest('hex'));
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('recognises only values shaped like our tokens', () => {
    expect(looksLikeSessionToken(generateSessionToken())).toBe(true);
    expect(looksLikeSessionToken('short')).toBe(false);
    expect(looksLikeSessionToken(`${'a'.repeat(42)}=`)).toBe(false);
    expect(looksLikeSessionToken(undefined)).toBe(false);
    expect(looksLikeSessionToken(42)).toBe(false);
  });
});

describe('sessionCookieSettings', () => {
  it('derives Max-Age from SESSION_TTL_HOURS and Secure from APP_BASE_URL / APP_ENV', () => {
    expect(
      sessionCookieSettings(
        testEnv({ APP_BASE_URL: 'http://localhost:3000', SESSION_TTL_HOURS: '2' }),
      ),
    ).toEqual({ maxAgeSeconds: 7200, secure: false });
    expect(
      sessionCookieSettings(testEnv({ APP_BASE_URL: 'https://shop.example.com' })).secure,
    ).toBe(true);
    expect(
      sessionCookieSettings(testEnv({ APP_BASE_URL: 'http://localhost:3000', APP_ENV: 'sandbox' }))
        .secure,
    ).toBe(true);
    expect(sessionCookieSettings(testEnv()).maxAgeSeconds).toBe(720 * 3600);
  });
});

describe('issueSession / clearSession (Set-Cookie attributes, design 4.1)', () => {
  const app = Fastify({ logger: false });
  const secureSettings = { maxAgeSeconds: 3600, secure: true };
  const localSettings = { maxAgeSeconds: 7200, secure: false };

  beforeAll(async () => {
    await app.register(cookie);
    app.post('/issue-secure', async (_request, reply) => {
      issueSession(reply, { token: 'T'.repeat(43), settings: secureSettings });
      return { ok: true };
    });
    app.post('/issue-local', async (_request, reply) => {
      issueSession(reply, { token: 'L'.repeat(43), settings: localSettings });
      return { ok: true };
    });
    app.post('/clear', async (_request, reply) => {
      clearSession(reply, secureSettings);
      return reply.status(204).send();
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('sets vc_session with HttpOnly, Path=/, SameSite=Lax, Max-Age and Secure when required', async () => {
    const response = await app.inject({ method: 'POST', url: '/issue-secure' });
    const header = response.headers['set-cookie'];
    expect(typeof header).toBe('string');
    const parsed = parseSetCookie(String(header));
    expect(parsed.name).toBe(SESSION_COOKIE);
    expect(parsed.value).toBe('T'.repeat(43));
    expect(parsed.attrs).toEqual({
      'max-age': '3600',
      path: '/',
      httponly: true,
      secure: true,
      samesite: 'Lax',
    });
  });

  it('omits Secure for plain-http local development', async () => {
    const response = await app.inject({ method: 'POST', url: '/issue-local' });
    const parsed = parseSetCookie(String(response.headers['set-cookie']));
    expect(parsed.attrs['max-age']).toBe('7200');
    expect(parsed.attrs.secure).toBeUndefined();
    expect(parsed.attrs.httponly).toBe(true);
    expect(parsed.attrs.samesite).toBe('Lax');
  });

  it('clears with the same attributes and Max-Age=0', async () => {
    const response = await app.inject({ method: 'POST', url: '/clear' });
    expect(response.statusCode).toBe(204);
    const parsed = parseSetCookie(String(response.headers['set-cookie']));
    expect(parsed.name).toBe(SESSION_COOKIE);
    expect(parsed.value).toBe('');
    expect(parsed.attrs['max-age']).toBe('0');
    expect(parsed.attrs.path).toBe('/');
    expect(parsed.attrs.httponly).toBe(true);
    expect(parsed.attrs.secure).toBe(true);
    expect(parsed.attrs.samesite).toBe('Lax');
    expect(parsed.attrs.expires).toBeDefined();
  });
});
