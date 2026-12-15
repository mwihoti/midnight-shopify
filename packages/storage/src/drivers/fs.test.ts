import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isStorageError } from '../port.js';
import type { FsStorageOptions } from '../port.js';
import { collectStream } from '../stream.js';

import { FS_METADATA_SUFFIX, createFsStorage } from './fs.js';

const SECRET = 'PLACEHOLDER_SINK_SECRET_32_CHARS_MIN_abcdef';
const BASE_URL = 'http://127.0.0.1:3000/api/v1/uploads';
const KEY = 'stores/store-1/products/product-1/assets/asset-1/v1/planner.pdf';
const PDF = new Uint8Array([...Buffer.from('%PDF-1.7\nreal bytes on a real disk\n%%EOF\n')]);

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'veil-storage-fs-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function options(overrides: Partial<FsStorageOptions> = {}): FsStorageOptions {
  return {
    driver: 'fs',
    appEnv: 'test',
    root,
    sink: { baseUrl: BASE_URL, secret: SECRET },
    ...overrides,
  };
}

function tokenOf(url: string): string {
  return url.slice(`${BASE_URL}/`.length);
}

describe('fs driver', () => {
  it('writes and reads real bytes under the configured root', async () => {
    const storage = createFsStorage(options());
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    await storage.acceptSinkUpload(tokenOf(intent.url), PDF);

    // The bytes are really on disk, at the key's path, byte for byte.
    const onDisk = await readFile(join(root, KEY));
    expect(new Uint8Array(onDisk)).toEqual(PDF);

    expect(await storage.head(KEY)).toEqual({
      sizeBytes: PDF.byteLength,
      contentType: 'application/pdf',
    });
    expect(await collectStream(await storage.read(KEY), 10_000)).toEqual(PDF);
  });

  it('creates the root and intermediate directories on demand', async () => {
    const nested = join(root, 'deeper', 'assets');
    const storage = createFsStorage(options({ root: nested }));
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    await storage.acceptSinkUpload(tokenOf(intent.url), PDF);
    expect((await stat(join(nested, KEY))).isFile()).toBe(true);
  });

  it('deletes the object and its metadata sidecar', async () => {
    const storage = createFsStorage(options());
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    await storage.acceptSinkUpload(tokenOf(intent.url), PDF);
    expect((await stat(join(root, `${KEY}${FS_METADATA_SUFFIX}`))).isFile()).toBe(true);

    await storage.delete(KEY);
    expect(await storage.head(KEY)).toBeNull();
    await expect(stat(join(root, KEY))).rejects.toThrowError(/ENOENT/);
    await expect(stat(join(root, `${KEY}${FS_METADATA_SUFFIX}`))).rejects.toThrowError(/ENOENT/);
  });

  it('reports a missing object as null / NOT_FOUND rather than throwing ENOENT', async () => {
    const storage = createFsStorage(options());
    expect(await storage.head(KEY)).toBeNull();
    await expect(storage.read(KEY)).rejects.toSatisfy((error) =>
      isStorageError(error, 'object_not_found'),
    );
    await expect(storage.delete(KEY)).resolves.toBeUndefined();
  });

  it('falls back to application/octet-stream when the sidecar is missing or corrupt', async () => {
    const storage = createFsStorage(options());
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    await storage.acceptSinkUpload(tokenOf(intent.url), PDF);
    await writeFile(join(root, `${KEY}${FS_METADATA_SUFFIX}`), 'not json', 'utf8');
    expect(await storage.head(KEY)).toEqual({
      sizeBytes: PDF.byteLength,
      contentType: 'application/octet-stream',
    });
  });

  it('refuses a key that would land on a metadata sidecar', async () => {
    const storage = createFsStorage(options());
    const key = `stores/s/products/p/assets/a/v1/file${FS_METADATA_SUFFIX}`;
    await expect(storage.head(key)).rejects.toSatisfy((error) =>
      isStorageError(error, 'invalid_key'),
    );
  });

  it('refuses a key that escapes the root, even one that passed the key check', async () => {
    const storage = createFsStorage(options());
    // `assertSafeObjectKey` already refuses these; the path re-check is defence in depth.
    for (const bad of ['../escape.pdf', 'a/../../escape.pdf', '/etc/passwd']) {
      await expect(storage.head(bad), bad).rejects.toThrowError(
        /not a valid storage key|escapes the storage root/,
      );
    }
    // And nothing was created outside the root.
    await expect(stat(join(root, '..', 'escape.pdf'))).rejects.toThrowError(/ENOENT/);
  });

  it('aborts a read that exceeds MAX_ASSET_BYTES instead of returning the extra bytes', async () => {
    const storage = createFsStorage(options({ maxAssetBytes: 16 }));
    // Write 64 bytes directly, as an endpoint that ignored the ceiling would have.
    await writeFile(join(root, 'big.bin'), Buffer.alloc(64, 7));
    const stream = await storage.read('big.bin');
    await expect(collectStream(stream, 1_000)).rejects.toSatisfy((error) =>
      isStorageError(error, 'object_too_large'),
    );
  });

  it('keeps two versions of the same asset side by side', async () => {
    const storage = createFsStorage(options());
    const v2 = KEY.replace('/v1/', '/v2/');
    for (const [key, body] of [
      [KEY, PDF],
      [v2, new Uint8Array([...Buffer.from('%PDF-1.7\nv2\n')])],
    ] as const) {
      const intent = await storage.createUploadIntent({
        key,
        contentType: 'application/pdf',
        sizeBytes: body.byteLength,
      });
      await storage.acceptSinkUpload(tokenOf(intent.url), body);
    }
    expect((await storage.head(KEY))?.sizeBytes).toBe(PDF.byteLength);
    expect((await storage.head(v2))?.sizeBytes).toBe(12);
  });

  it('refuses a replayed token without overwriting the stored bytes', async () => {
    const storage = createFsStorage(options());
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    await storage.acceptSinkUpload(tokenOf(intent.url), PDF);
    await expect(
      storage.acceptSinkUpload(tokenOf(intent.url), new Uint8Array([0x00])),
    ).rejects.toThrowError(/already been used/);
    expect(new Uint8Array(await readFile(join(root, KEY)))).toEqual(PDF);
  });
});
