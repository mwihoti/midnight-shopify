/**
 * `createStorage(options)` - the plain factory of M2 design §2.4, mirroring `createHushhAdapter(opts)`.
 * There is no DI container and none may be introduced.
 *
 * The options object is defined in THIS package (`port.ts`) and `apps/api` maps environment variables
 * onto it, so `@veilcommerce/storage` never imports `@veilcommerce/config` and the two packages stay
 * independent.
 *
 * The production guard is the point of this module: `memory` and `fs` keep asset bytes in process
 * memory or on a function's ephemeral disk, so a deployment that selected one would lose every
 * merchant file at the next cold start, silently. They are allowed only with APP_ENV `local` or
 * `test`, in the same spirit as `assertNoProductionMoney()` and the simulated-Hushh refusal.
 */
import { createFsStorage } from './drivers/fs.js';
import { createMemoryStorage } from './drivers/memory.js';
import { createS3Storage } from './drivers/s3.js';
import { NON_DURABLE_STORAGE_LABEL } from './labels.js';
import { storageError } from './port.js';
import type { StorageDriverId, StorageOptions, StoragePort } from './port.js';

/** The only app environments in which a non-durable driver may be selected (design §2.4). */
export const NON_DURABLE_APP_ENVS = ['local', 'test'] as const;

export type NonDurableAppEnv = (typeof NON_DURABLE_APP_ENVS)[number];

function isNonDurableAppEnv(appEnv: string): appEnv is NonDurableAppEnv {
  return (NON_DURABLE_APP_ENVS as readonly string[]).includes(appEnv);
}

/**
 * Refuse `STORAGE_DRIVER=memory|fs` outside `local`/`test`. Exported so a readiness probe or a
 * startup check can ask the question without building a port.
 */
export function assertDriverAllowed(driver: StorageDriverId, appEnv: string): void {
  if (typeof appEnv !== 'string' || appEnv.length === 0) {
    throw storageError('invalid_options', 'appEnv is required to select a storage driver', {
      details: { field: 'appEnv' },
    });
  }
  if (driver === 's3') return;
  if (isNonDurableAppEnv(appEnv)) return;
  throw storageError(
    'driver_not_allowed',
    `STORAGE_DRIVER="${driver}" is a development driver (${NON_DURABLE_STORAGE_LABEL}) and is only allowed with APP_ENV=local or APP_ENV=test (got "${appEnv}"); set STORAGE_DRIVER=s3 and configure R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY for this environment`,
    { details: { variable: 'STORAGE_DRIVER', driver, appEnv } },
  );
}

export function createStorage(options: StorageOptions): StoragePort {
  if (options === null || typeof options !== 'object') {
    throw storageError('invalid_options', 'createStorage requires an options object');
  }
  if (
    options.maxAssetBytes !== undefined &&
    (!Number.isSafeInteger(options.maxAssetBytes) || options.maxAssetBytes <= 0)
  ) {
    throw storageError('invalid_options', 'MAX_ASSET_BYTES must be a positive integer', {
      details: { variable: 'MAX_ASSET_BYTES' },
    });
  }
  assertDriverAllowed(options.driver, options.appEnv);
  switch (options.driver) {
    case 'memory':
      return createMemoryStorage(options);
    case 'fs':
      return createFsStorage(options);
    case 's3':
      return createS3Storage(options);
    default: {
      // Exhaustive: a new driver id is a compile error here, not a silent fallthrough.
      const unknown: never = options;
      throw storageError(
        'invalid_options',
        `STORAGE_DRIVER="${String((unknown as { driver?: unknown }).driver)}" is not a known storage driver`,
        { details: { variable: 'STORAGE_DRIVER' } },
      );
    }
  }
}

/** Non-secret summary for a startup log line or `/ready` (never includes keys or URLs). */
export function describeStorage(port: StoragePort): {
  driver: StorageDriverId;
  durable: boolean;
  label: string | undefined;
} {
  return {
    driver: port.driver,
    durable: port.durable,
    label: port.durable ? undefined : NON_DURABLE_STORAGE_LABEL,
  };
}
