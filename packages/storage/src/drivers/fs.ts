/**
 * `fs` driver (M2 design §2.2): bytes under `STORAGE_FS_ROOT` (`.veilcommerce/assets` by default),
 * for `pnpm dev`, CI and Playwright.
 *
 * Non-durable: a Vercel function's disk is ephemeral, so `createStorage` refuses this driver outside
 * APP_ENV=local/test. `.veilcommerce/` is gitignored and prettier-ignored.
 *
 * The content type is kept in a sidecar `<key>.meta.json`, because a filesystem has nowhere else to
 * put object metadata. Keys ending in that suffix are refused so a sidecar can never be mistaken for
 * an object. Every key is checked by `assertSafeObjectKey` before it reaches this module AND the
 * resolved path is re-checked against the root here, so a key can not escape the root even if the
 * first check is ever loosened.
 */
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';

import { storageError } from '../port.js';
import type { FsStorageOptions, NonDurableStoragePort, StoredObjectHead } from '../port.js';

import { createNonDurableStorage } from './non-durable.js';
import type { ByteStore } from './non-durable.js';

/** Suffix reserved for the content-type sidecar; a key may not end with it. */
export const FS_METADATA_SUFFIX = '.meta.json';

interface SidecarMetadata {
  readonly contentType: string;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
  );
}

export function createFsStorage(options: FsStorageOptions): NonDurableStoragePort {
  const root = resolve(options.root);
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;

  function pathFor(key: string): string {
    if (key.endsWith(FS_METADATA_SUFFIX)) {
      throw storageError('invalid_key', `an object key may not end with ${FS_METADATA_SUFFIX}`, {
        details: { field: 'key' },
      });
    }
    const full = resolve(root, key);
    if (!full.startsWith(rootPrefix)) {
      throw storageError('invalid_key', 'object key escapes the storage root', {
        details: { field: 'key' },
      });
    }
    return full;
  }

  async function readSidecar(path: string): Promise<string> {
    try {
      const raw = await readFile(`${path}${FS_METADATA_SUFFIX}`, 'utf8');
      const parsed = JSON.parse(raw) as SidecarMetadata;
      return typeof parsed.contentType === 'string' && parsed.contentType.length > 0
        ? parsed.contentType
        : 'application/octet-stream';
    } catch {
      // A missing or unreadable sidecar is not fatal: `complete` re-sniffs the bytes anyway.
      return 'application/octet-stream';
    }
  }

  const store: ByteStore = {
    async put(key, bytes, contentType) {
      const path = pathFor(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
      await writeFile(
        `${path}${FS_METADATA_SUFFIX}`,
        JSON.stringify({ contentType } satisfies SidecarMetadata),
        'utf8',
      );
    },

    async head(key): Promise<StoredObjectHead | null> {
      const path = pathFor(key);
      try {
        const stats = await stat(path);
        if (!stats.isFile()) return null;
        return { sizeBytes: stats.size, contentType: await readSidecar(path) };
      } catch (error) {
        if (isNotFound(error)) return null;
        throw storageError('upstream_failed', 'could not stat the stored object', { cause: error });
      }
    },

    async open(key) {
      const path = pathFor(key);
      try {
        const stats = await stat(path);
        if (!stats.isFile()) throw storageError('object_not_found', 'stored object does not exist');
      } catch (error) {
        if (isNotFound(error)) {
          throw storageError('object_not_found', 'stored object does not exist');
        }
        throw error;
      }
      return Readable.toWeb(createReadStream(path)) as unknown as ReadableStream<Uint8Array>;
    },

    async remove(key) {
      const path = pathFor(key);
      // `force` makes a missing object a no-op, which is what `delete` promises.
      await rm(path, { force: true });
      await rm(`${path}${FS_METADATA_SUFFIX}`, { force: true });
    },
  };

  return createNonDurableStorage('fs', store, options);
}
