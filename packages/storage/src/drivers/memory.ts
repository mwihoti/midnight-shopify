/**
 * `memory` driver (M2 design §2.2): bytes in a `Map`, for unit tests.
 *
 * Non-durable by definition - nothing survives the process. `createStorage` refuses it outside
 * APP_ENV=local/test.
 */
import { storageError } from '../port.js';
import type { MemoryStorageOptions, NonDurableStoragePort, StoredObjectHead } from '../port.js';
import { readableFromBytes } from '../stream.js';

import { createNonDurableStorage } from './non-durable.js';
import type { ByteStore } from './non-durable.js';

export function createMemoryStorage(options: MemoryStorageOptions): NonDurableStoragePort {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const store: ByteStore = {
    async put(key, bytes, contentType) {
      objects.set(key, { bytes, contentType });
    },
    async head(key): Promise<StoredObjectHead | null> {
      const found = objects.get(key);
      if (found === undefined) return null;
      return { sizeBytes: found.bytes.byteLength, contentType: found.contentType };
    },
    async open(key) {
      const found = objects.get(key);
      if (found === undefined) {
        throw storageError('object_not_found', 'stored object does not exist');
      }
      return readableFromBytes(found.bytes);
    },
    async remove(key) {
      objects.delete(key);
    },
  };
  return createNonDurableStorage('memory', store, options);
}
