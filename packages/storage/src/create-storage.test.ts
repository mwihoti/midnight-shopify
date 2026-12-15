import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  NON_DURABLE_APP_ENVS,
  assertDriverAllowed,
  createStorage,
  describeStorage,
} from './create-storage.js';
import { NON_DURABLE_STORAGE_LABEL, isNonDurableStorage } from './labels.js';
import { isNonDurableStoragePort, isStorageError } from './port.js';
import type { StorageOptions, StoragePort } from './port.js';

const SECRET = 'PLACEHOLDER_SINK_SECRET_32_CHARS_MIN_abcdef';
const SINK = { baseUrl: 'http://127.0.0.1:3000/api/v1/uploads', secret: SECRET } as const;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'veil-storage-factory-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function s3Options(appEnv: string): StorageOptions {
  return {
    driver: 's3',
    appEnv,
    endpoint: 'https://account.r2.cloudflarestorage.com',
    bucket: 'veilcommerce-assets',
    accessKeyId: 'PLACEHOLDER_R2_ACCESS_KEY_ID',
    secretAccessKey: 'PLACEHOLDER_R2_SECRET_ACCESS_KEY',
  };
}

describe('createStorage - driver selection', () => {
  it('builds each driver for an environment that allows it', () => {
    expect(createStorage({ driver: 'memory', appEnv: 'test', sink: SINK }).driver).toBe('memory');
    expect(createStorage({ driver: 'fs', appEnv: 'local', root, sink: SINK }).driver).toBe('fs');
    expect(createStorage(s3Options('production')).driver).toBe('s3');
  });

  it('marks only s3 as durable, and labels the others', () => {
    for (const options of [
      { driver: 'memory', appEnv: 'test', sink: SINK },
      { driver: 'fs', appEnv: 'test', root, sink: SINK },
    ] satisfies StorageOptions[]) {
      const port = createStorage(options);
      expect(port.durable, options.driver).toBe(false);
      expect(isNonDurableStorage(port), options.driver).toBe(true);
      expect(isNonDurableStoragePort(port), options.driver).toBe(true);
      expect(describeStorage(port)).toEqual({
        driver: options.driver,
        durable: false,
        label: NON_DURABLE_STORAGE_LABEL,
      });
    }
    const s3 = createStorage(s3Options('production'));
    expect(s3.durable).toBe(true);
    expect(isNonDurableStorage(s3)).toBe(false);
    expect(isNonDurableStoragePort(s3)).toBe(false);
    expect(describeStorage(s3)).toEqual({ driver: 's3', durable: true, label: undefined });
  });
});

describe('createStorage - the production guard (design §2.4)', () => {
  it('allows a non-durable driver only in local and test', () => {
    expect([...NON_DURABLE_APP_ENVS]).toEqual(['local', 'test']);
    for (const appEnv of NON_DURABLE_APP_ENVS) {
      expect(() => assertDriverAllowed('memory', appEnv), appEnv).not.toThrow();
      expect(() => assertDriverAllowed('fs', appEnv), appEnv).not.toThrow();
    }
  });

  it('refuses memory and fs everywhere else, naming the variable and the fix', () => {
    for (const appEnv of ['production', 'sandbox', 'staging', 'Local', 'LOCAL', 'preview']) {
      for (const driver of ['memory', 'fs'] as const) {
        try {
          createStorage(
            driver === 'memory'
              ? { driver, appEnv, sink: SINK }
              : { driver, appEnv, root, sink: SINK },
          );
          expect.unreachable(`expected ${driver} to be refused in ${appEnv}`);
        } catch (error) {
          expect(isStorageError(error, 'driver_not_allowed'), `${driver}/${appEnv}`).toBe(true);
          const message = (error as Error).message;
          expect(message, `${driver}/${appEnv}`).toContain('STORAGE_DRIVER');
          expect(message, `${driver}/${appEnv}`).toContain('APP_ENV=local');
          expect(message, `${driver}/${appEnv}`).toContain('STORAGE_DRIVER=s3');
          expect(message, `${driver}/${appEnv}`).toContain(appEnv);
          expect((error as { httpStatus?: number }).httpStatus).toBe(403);
        }
      }
    }
  });

  it('allows s3 in every environment, including local', () => {
    for (const appEnv of ['local', 'test', 'sandbox', 'production']) {
      expect(createStorage(s3Options(appEnv)).durable, appEnv).toBe(true);
    }
  });

  it('refuses a missing or empty appEnv rather than defaulting to something permissive', () => {
    for (const appEnv of ['', undefined as unknown as string]) {
      expect(
        () => createStorage({ driver: 'memory', appEnv, sink: SINK }),
        JSON.stringify(appEnv),
      ).toThrowError(/appEnv is required/);
    }
  });

  it('refuses an unknown driver id coming from untyped configuration', () => {
    const rogue = { driver: 'blob', appEnv: 'production' } as unknown as StorageOptions;
    expect(() => createStorage(rogue)).toThrowError(/STORAGE_DRIVER/);
  });

  it('refuses a nonsensical MAX_ASSET_BYTES', () => {
    for (const maxAssetBytes of [0, -1, 1.5]) {
      expect(
        () => createStorage({ driver: 'memory', appEnv: 'test', sink: SINK, maxAssetBytes }),
        String(maxAssetBytes),
      ).toThrowError(/MAX_ASSET_BYTES/);
    }
  });
});

describe('the port cannot hand out a download address (design §2.1, ADR-0012 decision 6)', () => {
  const ports: readonly StoragePort[] = [
    createStorage({ driver: 'memory', appEnv: 'test', sink: SINK }),
    createStorage(s3Options('production')),
  ];

  it('exposes exactly the four operations and the two markers', () => {
    for (const port of ports) {
      const own = Object.keys(port).sort();
      const expected =
        port.driver === 's3'
          ? ['createUploadIntent', 'delete', 'driver', 'durable', 'head', 'read']
          : [
              'acceptSinkUpload',
              'createUploadIntent',
              'delete',
              'driver',
              'durable',
              'head',
              'nonDurableLabel',
              'read',
            ];
      expect(own, port.driver).toEqual(expected);
    }
  });

  it('has no method that returns a public or signed download URL', () => {
    for (const port of ports) {
      const surface = port as unknown as Record<string, unknown>;
      for (const forbidden of [
        'getUrl',
        'getPublicUrl',
        'getSignedUrl',
        'signedUrl',
        'signDownloadUrl',
        'createDownloadUrl',
        'presign',
        'publicUrl',
        'objectUrl',
      ]) {
        expect(surface[forbidden], `${port.driver}.${forbidden}`).toBeUndefined();
      }
      // Only the upload intent may contain a URL at all, and it is a PUT target.
      const urlish = Object.keys(surface).filter((name) => /url/i.test(name));
      expect(urlish, port.driver).toEqual([]);
    }
  });
});
