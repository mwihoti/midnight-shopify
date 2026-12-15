import { describe, expect, it } from 'vitest';

import { isStorageError } from '../port.js';
import type { MemoryStorageOptions } from '../port.js';
import { collectStream } from '../stream.js';

import { createMemoryStorage } from './memory.js';

const SECRET = 'PLACEHOLDER_SINK_SECRET_32_CHARS_MIN_abcdef';
const BASE_URL = 'http://127.0.0.1:3000/api/v1/uploads';
const KEY = 'stores/store-1/products/product-1/assets/asset-1/v1/file.pdf';
const PDF = new Uint8Array([...Buffer.from('%PDF-1.7\nbody\n')]);

function options(overrides: Partial<MemoryStorageOptions> = {}): MemoryStorageOptions {
  return {
    driver: 'memory',
    appEnv: 'test',
    sink: { baseUrl: BASE_URL, secret: SECRET },
    ...overrides,
  };
}

function tokenOf(url: string): string {
  return url.slice(`${BASE_URL}/`.length);
}

describe('memory driver', () => {
  it('declares itself non-durable and labelled', () => {
    const storage = createMemoryStorage(options());
    expect(storage.driver).toBe('memory');
    expect(storage.durable).toBe(false);
    expect(storage.nonDurableLabel).toMatch(/non-durable/);
  });

  it('round-trips real bytes through the sink', async () => {
    const storage = createMemoryStorage(options());
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    expect(intent.method).toBe('PUT');
    expect(intent.url.startsWith(`${BASE_URL}/`)).toBe(true);
    expect(intent.headers).toEqual({ 'content-type': 'application/pdf' });

    await storage.acceptSinkUpload(tokenOf(intent.url), PDF);
    expect(await storage.head(KEY)).toEqual({
      sizeBytes: PDF.byteLength,
      contentType: 'application/pdf',
    });
    expect(await collectStream(await storage.read(KEY), 1_000)).toEqual(PDF);

    await storage.delete(KEY);
    expect(await storage.head(KEY)).toBeNull();
  });

  it('accepts an async-iterable body, as the sink route hands it over', async () => {
    const storage = createMemoryStorage(options());
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    async function* chunks(): AsyncGenerator<Uint8Array> {
      yield PDF.subarray(0, 4);
      yield PDF.subarray(4);
    }
    const head = await storage.acceptSinkUpload(tokenOf(intent.url), chunks());
    expect(head.sizeBytes).toBe(PDF.byteLength);
    expect(await collectStream(await storage.read(KEY), 1_000)).toEqual(PDF);
  });

  it('head is null and read raises NOT_FOUND for an absent object', async () => {
    const storage = createMemoryStorage(options());
    expect(await storage.head(KEY)).toBeNull();
    await expect(storage.read(KEY)).rejects.toSatisfy((error) =>
      isStorageError(error, 'object_not_found'),
    );
  });

  it('deleting an absent object is a no-op', async () => {
    const storage = createMemoryStorage(options());
    await expect(storage.delete(KEY)).resolves.toBeUndefined();
  });

  it('enforces the ceiling itself: a body larger than the token allows is refused', async () => {
    const storage = createMemoryStorage(
      options({ sink: { baseUrl: BASE_URL, secret: SECRET, maxUploadBytes: 8 } }),
    );
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: 4,
    });
    expect(intent.maxBytes).toBe(8);
    await expect(
      storage.acceptSinkUpload(tokenOf(intent.url), new Uint8Array(9)),
    ).rejects.toSatisfy((error) => isStorageError(error, 'object_too_large'));
    // Nothing was stored.
    expect(await storage.head(KEY)).toBeNull();
  });

  it('enforces the ceiling on a streamed body, chunk by chunk', async () => {
    const storage = createMemoryStorage(
      options({ sink: { baseUrl: BASE_URL, secret: SECRET, maxUploadBytes: 8 } }),
    );
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: 0,
    });
    let yielded = 0;
    async function* liar(): AsyncGenerator<Uint8Array> {
      for (let i = 0; i < 100; i += 1) {
        yielded += 1;
        yield new Uint8Array(4);
      }
    }
    await expect(storage.acceptSinkUpload(tokenOf(intent.url), liar())).rejects.toThrowError(
      /ceiling/,
    );
    // The read stopped as soon as the ceiling was passed instead of draining 400 bytes.
    expect(yielded).toBe(3);
  });

  it('clamps a caller ceiling down but never up', async () => {
    const storage = createMemoryStorage(
      options({ sink: { baseUrl: BASE_URL, secret: SECRET, maxUploadBytes: 1024 } }),
    );
    const lower = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: 1,
      maxBytes: 16,
    });
    expect(lower.maxBytes).toBe(16);
    const higher = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: 1,
      maxBytes: 10_000_000,
    });
    expect(higher.maxBytes).toBe(1024);
  });

  it('refuses an intent whose declared size already exceeds the ceiling', async () => {
    const storage = createMemoryStorage(
      options({ sink: { baseUrl: BASE_URL, secret: SECRET, maxUploadBytes: 8 } }),
    );
    await expect(
      storage.createUploadIntent({ key: KEY, contentType: 'application/pdf', sizeBytes: 9 }),
    ).rejects.toSatisfy((error) => isStorageError(error, 'object_too_large'));
  });

  it('refuses a replayed token', async () => {
    const storage = createMemoryStorage(options());
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    await storage.acceptSinkUpload(tokenOf(intent.url), PDF);
    await expect(storage.acceptSinkUpload(tokenOf(intent.url), PDF)).rejects.toThrowError(
      /already been used/,
    );
  });

  it('refuses an expired token', async () => {
    let now = new Date('2026-12-14T12:00:00Z');
    const storage = createMemoryStorage(options({ clock: () => now }));
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
      expiresInSeconds: 60,
    });
    expect(intent.expiresAt.toISOString()).toBe('2026-12-14T12:01:00.000Z');
    now = new Date('2026-12-14T12:01:01Z');
    await expect(storage.acceptSinkUpload(tokenOf(intent.url), PDF)).rejects.toThrowError(
      /expired/,
    );
  });

  it('refuses a forged token', async () => {
    const storage = createMemoryStorage(options());
    await expect(storage.acceptSinkUpload('forged.token', PDF)).rejects.toThrowError(/not valid/);
  });

  it('refuses an unsafe key at every entry point', async () => {
    const storage = createMemoryStorage(options());
    for (const bad of ['../escape', 'a//b', '/abs', '']) {
      await expect(
        storage.createUploadIntent({ key: bad, contentType: 'text/plain', sizeBytes: 1 }),
        bad,
      ).rejects.toSatisfy((error) => isStorageError(error, 'invalid_key'));
      await expect(storage.head(bad), bad).rejects.toThrowError(/not a valid storage key/);
      await expect(storage.read(bad), bad).rejects.toThrowError(/not a valid storage key/);
      await expect(storage.delete(bad), bad).rejects.toThrowError(/not a valid storage key/);
    }
  });

  it('refuses to build without a usable sink secret or base URL', () => {
    expect(() =>
      createMemoryStorage(options({ sink: { baseUrl: BASE_URL, secret: 'short' } })),
    ).toThrowError(/STORAGE_SINK_SECRET/);
    expect(() =>
      createMemoryStorage(options({ sink: { baseUrl: 'not-a-url', secret: SECRET } })),
    ).toThrowError(/absolute http\(s\) base URL/);
  });
});
