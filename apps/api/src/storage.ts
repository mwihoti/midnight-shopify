/**
 * Environment -> `@veilcommerce/storage` options, and the one `createStorage()` call in the API
 * (M2 design §2.4, ADR-0012 decisions 1 and 5).
 *
 * `@veilcommerce/storage` deliberately does not import `@veilcommerce/config` (M2 design §11, wave A
 * deviation 13), so the mapping lives here. Two rules are load-bearing:
 *
 * 1. **A non-durable driver is refused outside local development and tests.** The rule is not
 *    re-derived here: `assertDurableStorage` from `@veilcommerce/config` is the single statement of
 *    it (`APP_ENV=local` or `NODE_ENV=test`, because `APP_ENV` has no `test` member).
 * 2. **A storage failure must not stop the rest of the API.** `STORAGE_DRIVER` defaults to `fs`, so a
 *    sandbox deployment would otherwise fail to boot. `resolveApiStorage` therefore never throws: it
 *    returns an {@link UnconfiguredStorage} carrying a non-secret reason, the asset routes answer
 *    `503` naming the configuration (design §2.4) and everything else keeps working - the same shape
 *    as `/ready` reporting `redis: "not-configured"`.
 *
 * Nothing here logs or returns an object key, a presigned URL or a sink token (THREAT_MODEL T17).
 * The only values that ever appear in a reason string are variable NAMES.
 */
import { type ApiEnv, assertDurableStorage, type StorageDriver } from '@veilcommerce/config';
import { AppError } from '@veilcommerce/shared';
import {
  createStorage,
  describeStorage,
  isNonDurableStoragePort,
  type NonDurableStoragePort,
  type StorageOptions,
  type StoragePort,
} from '@veilcommerce/storage';

/** Path of the development upload sink, relative to the `/v1` prefix (design §7.3). */
export const UPLOAD_SINK_PATH = '/uploads';

/**
 * Where a browser reaches the sink. The API is hosted inside `apps/web` as `/api/*` (ADR-0010), so
 * the intent URL must carry that prefix; a browser PUT then stays same-origin with `APP_BASE_URL`,
 * which is also what the CSP `connect-src 'self'` of apps/web allows.
 */
export function sinkBaseUrlFor(env: ApiEnv): string {
  return `${env.APP_BASE_URL.replace(/\/+$/, '')}/api/v1${UPLOAD_SINK_PATH}`;
}

export interface StorageMappingOptions {
  /** Override the sink base URL (tests, or a deployment that serves the API on its own host). */
  sinkBaseUrl?: string | undefined;
  /** Injected for tests. */
  clock?: (() => Date) | undefined;
  /** Injected for tests of the `s3` driver; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch | undefined;
}

/**
 * `createStorage` refuses `memory`/`fs` unless it is told `local` or `test`. `APP_ENV` has no
 * `test` member (wave A deviation 16), so a vitest run reports itself through `NODE_ENV`.
 */
function portableAppEnv(env: ApiEnv): string {
  if (env.APP_ENV === 'local') return 'local';
  if (env.NODE_ENV === 'test') return 'test';
  return env.APP_ENV;
}

/** Map the validated API environment onto the storage package's options object. */
export function storageOptionsFromEnv(
  env: ApiEnv,
  options: StorageMappingOptions = {},
): StorageOptions {
  const common = {
    appEnv: portableAppEnv(env),
    maxAssetBytes: env.MAX_ASSET_BYTES,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  };
  const sink = {
    baseUrl: options.sinkBaseUrl ?? sinkBaseUrlFor(env),
    // An absent secret is passed through as an empty string so the driver raises the refusal that
    // names STORAGE_SINK_SECRET, instead of this module inventing a second message for it.
    secret: env.STORAGE_SINK_SECRET ?? '',
    maxUploadBytes: env.MAX_SINK_UPLOAD_BYTES,
  };
  switch (env.STORAGE_DRIVER) {
    case 'memory':
      return { driver: 'memory', ...common, sink };
    case 'fs':
      return { driver: 'fs', root: env.STORAGE_FS_ROOT, ...common, sink };
    case 's3':
      return {
        driver: 's3',
        ...common,
        // Present whenever STORAGE_DRIVER=s3 (apiEnvSchema's superRefine); `?? ''` only keeps the
        // types honest, and the driver names the missing variable if one ever is empty.
        endpoint: env.R2_ENDPOINT ?? '',
        bucket: env.R2_BUCKET ?? '',
        accessKeyId: env.R2_ACCESS_KEY_ID ?? '',
        secretAccessKey: env.R2_SECRET_ACCESS_KEY ?? '',
        region: env.R2_REGION,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      };
  }
}

/** Non-secret summary of the active port; safe for a startup log line and for `/ready`. */
export interface StorageDescription {
  driver: StorageDriver;
  durable: boolean;
  /** Human-readable marker for a non-durable driver; `undefined` when durable. */
  label?: string | undefined;
}

export interface ConfiguredStorage {
  readonly configured: true;
  readonly port: StoragePort;
  readonly description: StorageDescription;
}

export interface UnconfiguredStorage {
  readonly configured: false;
  readonly driver: StorageDriver;
  /** Non-secret explanation naming the variable(s) to set. Never a key, URL or token. */
  readonly reason: string;
}

export type ApiStorage = ConfiguredStorage | UnconfiguredStorage;

declare module 'fastify' {
  interface FastifyInstance {
    /**
     * Object storage for merchant assets. Decorated on the ROOT instance, because route modules are
     * plain async plugins and anything decorated inside one is invisible outside it (design §7).
     * `configured: false` means the asset routes answer 503 while the rest of the API works.
     */
    storage: ApiStorage;
  }
}

function reasonOf(error: unknown): string {
  if (error instanceof Error && typeof error.message === 'string' && error.message.length > 0) {
    return error.message;
  }
  return 'storage could not be configured';
}

/**
 * Build the storage port for this process. Never throws: a misconfiguration becomes a reported
 * `configured: false` so only the asset routes fail (design §2.4).
 */
export function resolveApiStorage(env: ApiEnv, options: StorageMappingOptions = {}): ApiStorage {
  try {
    // The single statement of "a non-durable driver needs APP_ENV=local or NODE_ENV=test"; the
    // driver repeats it with its own message, and neither is re-derived here.
    assertDurableStorage({
      APP_ENV: env.APP_ENV,
      NODE_ENV: env.NODE_ENV,
      STORAGE_DRIVER: env.STORAGE_DRIVER,
    });
    const port = createStorage(storageOptionsFromEnv(env, options));
    return { configured: true, port, description: describeStorage(port) };
  } catch (error) {
    return { configured: false, driver: env.STORAGE_DRIVER, reason: reasonOf(error) };
  }
}

/**
 * `503 UPSTREAM_UNAVAILABLE` naming the configuration, for the asset routes when storage is absent
 * (design §2.4 and §7.5). The message carries variable names only.
 */
export function storageUnavailable(storage: UnconfiguredStorage): AppError {
  return new AppError(
    'UPSTREAM_UNAVAILABLE',
    `file storage is not configured (STORAGE_DRIVER="${storage.driver}"): ${storage.reason}`,
    { details: { reason: 'storage_not_configured', driver: storage.driver } },
  );
}

/** The configured port, or the 503 of {@link storageUnavailable}. */
export function requireStoragePort(storage: ApiStorage): StoragePort {
  if (!storage.configured) throw storageUnavailable(storage);
  return storage.port;
}

/**
 * The sink-accepting port, or `null` for `s3` (where the browser PUTs to R2 directly and the sink
 * route is not registered at all).
 */
export function sinkPortOf(storage: ApiStorage): NonDurableStoragePort | null {
  if (!storage.configured) return null;
  return isNonDurableStoragePort(storage.port) ? storage.port : null;
}
