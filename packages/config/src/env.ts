/**
 * Environment schema and startup validation for VeilCommerce (plan section 11).
 *
 * - `serverEnvSchema` / `loadServerEnv()`  : everything a worker/issuer process needs (the full set).
 * - `apiEnvSchema` / `loadApiEnv()`        : the narrow subset the HTTP API needs (M1 design §2); it
 *                                            also runs as a Vercel function, where Redis, R2, email
 *                                            and Midnight node settings do not exist.
 * - `publicEnvSchema` / `loadPublicEnv()`  : the NEXT_PUBLIC_* subset safe for browser bundles.
 * - `assertDurableStorage()`               : explicit guard. The non-durable storage drivers
 *                                            (`memory`, `fs`) are refused unless APP_ENV=local or
 *                                            NODE_ENV=test (ADR-0012). Called by `createStorage()`
 *                                            in `@veilcommerce/storage`, not by the loaders: the
 *                                            asset routes must fail with 503 while the rest of the
 *                                            API keeps working (M2 design §2.4).
 * - `assertNoProductionMoney()`            : explicit guard. Any Midnight network id containing
 *                                            "mainnet" is refused UNCONDITIONALLY (plan section 7:
 *                                            mainnet is out of scope for the MVP; lifting this is
 *                                            a deliberate ADR-level change, not a flag). Live
 *                                            payment providers are refused unless APP_ENV=production
 *                                            AND ALLOW_PRODUCTION_PAYMENTS=true.
 *
 * Validation errors are aggregated into one readable message so a misconfigured deployment
 * fails fast at boot with the full list of problems instead of one at a time.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Enumerations
// ---------------------------------------------------------------------------

export const APP_ENVIRONMENTS = ['local', 'sandbox', 'production'] as const;
export const appEnvironmentSchema = z.enum(APP_ENVIRONMENTS);
export type AppEnvironment = z.infer<typeof appEnvironmentSchema>;

/**
 * `fake` is the labelled SIMULATION adapter; `hushh` is "Pay with Hushh - NIGHT on Midnight
 * testnet" (`@veilcommerce/payments-hushh`, chain-watched, test networks only).
 */
/**
 * Literal duplicate of `@veilcommerce/shared`'s `PAYMENT_PROVIDER_IDS`: this package has no
 * workspace dependencies by design, so it cannot import shared. `packages/db/src/schema/
 * enums.test.ts` pins the two arrays equal (db already depends on both).
 */
export const PAYMENT_PROVIDERS = [
  'fake',
  'coinbase',
  'btcpay',
  'hushh',
  'request-network',
  'onchain-watcher',
] as const;
export const paymentProviderSchema = z.enum(PAYMENT_PROVIDERS);
export type PaymentProvider = z.infer<typeof paymentProviderSchema>;

/**
 * Midnight networks the vendored Hushh contracts are deployed on. `preview` is deliberately NOT
 * accepted (Hushh is not deployed there) and nothing containing "mainnet" ever is: the enum is
 * the first refusal, `productionMoneyViolations()` the second. The default is the local devnet.
 */
/**
 * Private asset storage drivers (ADR-0012, M2 design §2.2). Only `s3` is DURABLE: `fs` keeps bytes
 * under `STORAGE_FS_ROOT` and `memory` keeps them in the process heap, so both lose merchant files
 * at the next cold start. They exist so `pnpm dev`, CI and Playwright can prove the M2 gate with no
 * cloud account at all.
 */
export const STORAGE_DRIVERS = ['memory', 'fs', 's3'] as const;
export const storageDriverSchema = z.enum(STORAGE_DRIVERS);
export type StorageDriver = (typeof STORAGE_DRIVERS)[number];

/** Drivers whose bytes survive a process restart. Everything else is development-only. */
export const DURABLE_STORAGE_DRIVERS = ['s3'] as const satisfies readonly StorageDriver[];

export function isDurableStorageDriver(driver: string): boolean {
  return (DURABLE_STORAGE_DRIVERS as readonly string[]).includes(driver);
}

/** Default driver: a fresh clone gets working uploads with no cloud account (ADR-0012, neutral §1). */
export const DEFAULT_STORAGE_DRIVER = 'fs' as const satisfies StorageDriver;
/** Where the `fs` driver keeps bytes. Gitignored and prettier-ignored. */
export const DEFAULT_STORAGE_FS_ROOT = '.veilcommerce/assets';
/** R2 expects the literal region `auto`; any other S3-compatible endpoint may need a real one. */
export const DEFAULT_R2_REGION = 'auto';
/** Request Network's public sandbox API (ADR-0007). */
export const DEFAULT_REQUEST_NETWORK_API_BASE_URL = 'https://api.request.network';
/** Sepolia (ADR-0007 decision 1: pinned outside production). */
export const DEFAULT_SEPOLIA_CHAIN_ID = 11_155_111;
/** Base Sepolia (ADR-0007 decision 2: the onchain-watcher fallback's sandbox chain). */
export const DEFAULT_BASE_SEPOLIA_CHAIN_ID = 84_532;
/** Confirmations the onchain-watcher waits for before treating a transfer as final. */
export const DEFAULT_ONCHAIN_CONFIRMATIONS = 2;
/** 50 MiB: the largest product file the `s3` driver accepts (M2 design §3.5). */
export const MAX_ASSET_BYTES_CEILING = 52_428_800;
/**
 * 1 MiB: the hard ceiling for the dev-only sink, because three caps sit between a browser and the
 * API (Next's server-action body limit, the ADR-0010 `inject()` bridge, Fastify's `bodyLimit`).
 */
export const MAX_SINK_UPLOAD_BYTES_CEILING = 1_048_576;
/** HMAC-SHA256 key length floor for `PUT /v1/uploads/:token` tokens (M2 design §7.3). */
export const STORAGE_SINK_SECRET_MIN_LENGTH = 32;

/** The `R2_*` names the `s3` driver cannot sign a request without (M2 design §4). */
export const S3_REQUIRED_KEYS = [
  'R2_ENDPOINT',
  'R2_BUCKET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
] as const;
export type S3RequiredKey = (typeof S3_REQUIRED_KEYS)[number];

export const HUSHH_NETWORKS = ['undeployed', 'preprod'] as const;
export type HushhNetwork = (typeof HUSHH_NETWORKS)[number];
export const hushhNetworkSchema = z.string().transform((raw, ctx): HushhNetwork => {
  const value = raw.trim().toLowerCase();
  if (isMainnetNetworkId(value)) {
    ctx.addIssue({
      code: 'custom',
      message: `"${value}" targets mainnet: ${MAINNET_REFUSED_REASON}`,
    });
    return z.NEVER;
  }
  if (!(HUSHH_NETWORKS as readonly string[]).includes(value)) {
    ctx.addIssue({
      code: 'custom',
      message: `must be one of ${HUSHH_NETWORKS.join(' | ')} (Hushh is not deployed on preview; mainnet is refused)`,
    });
    return z.NEVER;
  }
  return value as HushhNetwork;
});

/** Lower-case hex Midnight contract address (32 bytes) as the Hushh SDK and indexer print it. */
const contractAddressHex = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(0x)?[0-9a-f]{64}$/, 'must be a 32-byte hex contract address');

/** Lower-case `0x`-prefixed EVM address (20 bytes) - the `onchain-watcher` USDC contract. */
const evmAddressHex = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^0x[0-9a-f]{40}$/, 'must be a 20-byte 0x-prefixed EVM address');

/**
 * Known Midnight network identifiers.
 *
 * `@midnight-ntwrk/midnight-js-network-id` (4.x, checked 2026-12-10) types `NetworkId` as a plain
 * `string` and no longer ships an enum, so we validate a lowercase slug and keep this list purely
 * as documentation / autocomplete. `mainnet` is listed only so the guard can name it; it is
 * always refused by `assertNoProductionMoney()` and `loadPublicEnv()`, whatever the other flags say.
 */
export const KNOWN_MIDNIGHT_NETWORK_IDS = [
  'undeployed',
  'devnet',
  'preview',
  'preprod',
  'testnet',
  'mainnet',
] as const;
export type KnownMidnightNetworkId = (typeof KNOWN_MIDNIGHT_NETWORK_IDS)[number];

export const midnightNetworkIdSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'must be a lowercase slug such as "undeployed" or "preprod"');

export function isMainnetNetworkId(networkId: string): boolean {
  return networkId.trim().toLowerCase().includes('mainnet');
}

/** Reason string used wherever a mainnet network id is refused; stable for tests and docs. */
export const MAINNET_REFUSED_REASON =
  'Midnight mainnet is out of scope for the MVP (plan section 7) and is refused regardless of APP_ENV or ALLOW_PRODUCTION_PAYMENTS';

// ---------------------------------------------------------------------------
// Primitive helpers
// ---------------------------------------------------------------------------

const booleanString = z
  .union([z.boolean(), z.string()])
  .transform((value) =>
    typeof value === 'boolean' ? value : value.trim().toLowerCase() === 'true',
  );

const port = z.coerce.number().int().min(1).max(65535);

const httpUrl = z.url({ protocol: /^https?$/ });
const wsUrl = z.url({ protocol: /^wss?$/ });

/** Non-empty string; the common case for keys and secrets. */
const requiredString = z.string().trim().min(1, 'must not be empty');

/** Optional string where empty strings mean "unset". */
const optionalString = z
  .string()
  .trim()
  .transform((value) => (value.length === 0 ? undefined : value))
  .optional();

const logLevel = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });
const redisUrl = z.url({ protocol: /^rediss?$/ });

/** Filesystem root for the `fs` storage driver; relative paths resolve from the repo root. */
const storageFsRoot = z.string().min(1, 'must not be empty');
/** Sink-token HMAC key. Short keys are refused outright rather than silently accepted. */
const storageSinkSecret = z
  .string()
  .min(
    STORAGE_SINK_SECRET_MIN_LENGTH,
    `must be at least ${STORAGE_SINK_SECRET_MIN_LENGTH} characters (generate one with \`openssl rand -hex 32\`)`,
  );
/** S3 region label; `auto` for Cloudflare R2. */
const r2Region = z.string().min(1, 'must not be empty');
/**
 * Byte ceilings: positive integers, each capped at its hard maximum so configuration can only lower
 * a limit, never raise it. Typed on a `string | undefined` input so it can sit behind
 * {@link optionalString} in a pipe (empty string means "use the default").
 */
const byteCeiling = (max: number) => z.coerce.number<string | undefined>().int().min(1).max(max);

/**
 * Global rate-limit ceiling: requests a minute per `request.ip`, applied to every route that has no
 * stricter per-route policy (login and register are 10/min; see `AUTH_RATE_LIMIT`).
 *
 * The default of 120 is the production value and RAISING IT WEAKENS ABUSE PROTECTION
 * (THREAT_MODEL T16/T19), so a deployment should lower it or leave it alone. It exists as a knob for
 * one honest reason: when the API runs in-process inside the web app (ADR-0010) and the host sets no
 * platform client-IP header, `lib/api/server.ts` cannot learn the visitor's address, so every
 * server-rendered call is keyed by the loopback peer and ALL callers share one bucket. That is the
 * case for `pnpm start` on a developer machine and for the Playwright suite, where one bucket for a
 * whole run makes tests order-dependent; it is NOT the case on Vercel, which supplies the address.
 */
export const RATE_LIMIT_MAX_MIN = 1;
export const RATE_LIMIT_MAX_MAX = 1_000_000;
export const DEFAULT_RATE_LIMIT_MAX = 120;
const rateLimitMax = z.coerce
  .number<string | undefined>()
  .int()
  .min(RATE_LIMIT_MAX_MIN)
  .max(RATE_LIMIT_MAX_MAX)
  .default(DEFAULT_RATE_LIMIT_MAX);

/** Server-side session lifetime (M1 design §2): 1 hour .. 30 days, default 30 days. */
export const SESSION_TTL_HOURS_MIN = 1;
export const SESSION_TTL_HOURS_MAX = 720;
const sessionTtlHours = z.coerce
  .number()
  .int()
  .min(SESSION_TTL_HOURS_MIN)
  .max(SESSION_TTL_HOURS_MAX)
  .default(SESSION_TTL_HOURS_MAX);

/**
 * Reverse-proxy trust for `X-Forwarded-*` headers (Fastify `trustProxy`).
 *   - unset / "" / "false"  -> false: `request.ip` is the socket peer; forwarded headers are ignored.
 *                              Default, and the only safe value when the API is reachable directly.
 *   - "true"                -> true: trust every hop (ONLY behind a proxy that overwrites the header).
 *   - "10.0.0.0/8, ::1"     -> list of IPs / CIDRs that are trusted to set the header (preferred).
 * Rate limiting and request logs key on `request.ip`, so trusting an untrusted hop lets a client
 * rotate X-Forwarded-For to dodge the limiter (THREAT_MODEL T16/T19).
 */
export type TrustProxy = boolean | string[];
const TRUST_PROXY_ENTRY = /^[0-9a-fA-F.:]+(\/\d{1,3})?$|^loopback$|^linklocal$|^uniquelocal$/;
const trustProxy = z.union([z.boolean(), z.string()]).transform((value, ctx): TrustProxy => {
  if (typeof value === 'boolean') return value;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === '' || trimmed === 'false') return false;
  if (trimmed === 'true') return true;
  const entries = trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const invalid = entries.filter((entry) => !TRUST_PROXY_ENTRY.test(entry));
  if (entries.length === 0 || invalid.length > 0) {
    ctx.addIssue({
      code: 'custom',
      message: `must be "false", "true" or a comma-separated list of IPs/CIDRs (invalid: ${invalid.join(', ') || '(empty)'})`,
    });
    return z.NEVER;
  }
  return entries;
});

// ---------------------------------------------------------------------------
// Private asset storage: the s3 credential requirement (ADR-0012, M2 design §4)
// ---------------------------------------------------------------------------

/**
 * The fields the `s3` credential requirement reads, declared structurally so the IDENTICAL check
 * can be attached to both {@link serverEnvSchema} and {@link apiEnvSchema}. M2 design §4 requires
 * every key in the API schema to exist in the server schema with an identical parser, and the
 * conditional requirement to be a `superRefine` on the schema rather than a check hidden in a
 * driver - a deployment with `STORAGE_DRIVER=s3` and a missing credential must fail at startup
 * with the variable named, not on the first upload.
 */
export interface StorageS3Requirements {
  readonly STORAGE_DRIVER: StorageDriver;
  readonly R2_ENDPOINT?: string | undefined;
  readonly R2_BUCKET?: string | undefined;
  readonly R2_ACCESS_KEY_ID?: string | undefined;
  readonly R2_SECRET_ACCESS_KEY?: string | undefined;
}

/** Message suffix used for every missing `R2_*` variable; stable for tests and docs. */
export const S3_CREDENTIAL_REQUIRED_REASON =
  'is required when STORAGE_DRIVER=s3 (ADR-0012); use STORAGE_DRIVER=fs for local development and CI, which needs no cloud account';

function requireS3Credentials(value: StorageS3Requirements, ctx: z.core.$RefinementCtx): void {
  if (value.STORAGE_DRIVER !== 's3') return;
  for (const key of S3_REQUIRED_KEYS) {
    if (value[key] === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: S3_CREDENTIAL_REQUIRED_REASON,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Server schema (API, worker, privacy-issuer). Never ship these to the browser.
// ---------------------------------------------------------------------------

export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_ENV: appEnvironmentSchema.default('local'),
    ALLOW_PRODUCTION_PAYMENTS: booleanString.default(false),
    LOG_LEVEL: logLevel.default('info'),

    APP_BASE_URL: httpUrl,
    API_BASE_URL: httpUrl.default('http://localhost:4000'),
    API_PORT: port.default(4000),
    /**
     * Interface the API binds to. Loopback by default so a developer machine never exposes the API
     * on the LAN or Docker bridge networks; containers/deployments set `0.0.0.0` (or a private
     * interface) explicitly. Same shape as ISSUER_BIND_HOST.
     */
    API_BIND_HOST: z.string().trim().min(1).default('127.0.0.1'),
    /** Fastify `trustProxy`; false unless the deployment sits behind a header-rewriting proxy. */
    TRUST_PROXY: trustProxy.default(false),
    /** Global requests/minute per client IP; typed here too so `ServerEnv` stays a superset. */
    RATE_LIMIT_MAX: optionalString.pipe(rateLimitMax),
    PRIVACY_ISSUER_PORT: port.default(4100),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),

    DATABASE_URL: postgresUrl,
    REDIS_URL: redisUrl,
    /** Session lifetime; typed here too so `ServerEnv` stays a superset of `ApiEnv`. */
    SESSION_TTL_HOURS: sessionTtlHours,

    SUPABASE_URL: httpUrl,
    SUPABASE_ANON_KEY: requiredString,
    SUPABASE_SERVICE_ROLE_KEY: requiredString,

    /**
     * Private asset storage (ADR-0012, M2 design §4). `STORAGE_DRIVER` selects the port driver:
     *   - `s3`     : any S3-compatible endpoint (Cloudflare R2 in production, MinIO locally). The only
     *                DURABLE driver and the only one a deployment may use.
     *   - `fs`     : bytes under `STORAGE_FS_ROOT`, PUT through the API's own dev-only sink route.
     *   - `memory` : in-process sink; unit tests only.
     * Defaults to `fs` so a fresh clone has working uploads with no cloud account.
     *
     * The refusal of a non-durable driver outside `APP_ENV=local` / `NODE_ENV=test` deliberately does
     * NOT live in this schema: see {@link assertDurableStorage}. A schema-level refusal would stop a
     * sandbox deployment from booting at all, whereas M2 design §2.4 requires the asset routes to
     * answer `503 SERVICE_UNAVAILABLE` while the rest of the API keeps working.
     */
    STORAGE_DRIVER: storageDriverSchema.default(DEFAULT_STORAGE_DRIVER),
    STORAGE_FS_ROOT: optionalString.pipe(storageFsRoot.default(DEFAULT_STORAGE_FS_ROOT)),
    /**
     * HMAC-SHA256 key for `PUT /v1/uploads/:token` sink tokens (M2 design §7.3). Needed by the
     * `fs` / `memory` drivers only; when unset those drivers refuse to issue an upload intent and the
     * asset routes answer 503. Never required by `s3`, which presigns against the R2 credentials.
     */
    STORAGE_SINK_SECRET: optionalString.pipe(storageSinkSecret.optional()),
    /** Hard byte ceiling for a stored asset; also the upper bound config may ask for (50 MiB). */
    MAX_ASSET_BYTES: optionalString.pipe(
      byteCeiling(MAX_ASSET_BYTES_CEILING).default(MAX_ASSET_BYTES_CEILING),
    ),
    /** Hard byte ceiling for the dev-only sink; bounded by the ADR-0010 bridge limit (1 MiB). */
    MAX_SINK_UPLOAD_BYTES: optionalString.pipe(
      byteCeiling(MAX_SINK_UPLOAD_BYTES_CEILING).default(MAX_SINK_UPLOAD_BYTES_CEILING),
    ),

    /**
     * Cloudflare R2 (or any S3-compatible endpoint). Unconditionally required until ADR-0012; now
     * optional and required ONLY when `STORAGE_DRIVER=s3`, enforced by the `superRefine` below. The
     * token must be scoped to object read/write on one bucket, with no bucket administration and no
     * public access (plan §9, RUNBOOK §12).
     */
    R2_ENDPOINT: optionalString.pipe(httpUrl.optional()),
    R2_BUCKET: optionalString,
    R2_ACCESS_KEY_ID: optionalString,
    R2_SECRET_ACCESS_KEY: optionalString,
    /** R2 expects the literal `auto`; other S3-compatible endpoints may need a real region. */
    R2_REGION: optionalString.pipe(r2Region.default(DEFAULT_R2_REGION)),

    PAYMENT_PROVIDER: paymentProviderSchema.default('fake'),
    /** Reserved: no adapter reads this today. Real providers use per-account credentials sealed
     * into `payment_accounts.secret_ref` (ADR-0007, ADR-0013), never one global platform key. */
    PAYMENT_API_KEY: requiredString,
    /** The `fake` SIMULATION adapter's webhook HMAC secret (M3) - the one concrete use the plan's
     * named variable has: `createFakeAdapter` defaults to it so a test or local demo webhook can
     * be signed without wiring a payment account at all. Real providers' webhook secrets are
     * per-account (sealed into `secret_ref`), never this one. */
    PAYMENT_WEBHOOK_SECRET: requiredString,
    /**
     * `payment_accounts.secret_ref` / `orders.customer_email_encrypted` envelope key (M3,
     * ADR-0013). Same shape as `STORAGE_SINK_SECRET`: a 32-byte key as 64 hex characters,
     * `openssl rand -hex 32`, read once at boot and never written to the database or logs. Unset
     * = `apps/api` cannot seal a payment account's API key or encrypt a buyer's email, so checkout
     * and payment-account routes answer 503 naming this variable, exactly like unset
     * `STORAGE_SINK_SECRET` does for uploads.
     */
    SECRET_ENCRYPTION_KEY: optionalString.pipe(storageSinkSecret.optional()),
    /** Request Network API base URL (ADR-0007); the Sepolia sandbox by default. */
    REQUEST_NETWORK_API_BASE_URL: optionalString.pipe(
      httpUrl.default(DEFAULT_REQUEST_NETWORK_API_BASE_URL),
    ),
    /** EVM chain id the `request-network` adapter pins to outside production (ADR-0007: Sepolia). */
    REQUEST_NETWORK_CHAIN_ID: optionalString.pipe(
      z.coerce.number<string | undefined>().int().positive().default(DEFAULT_SEPOLIA_CHAIN_ID),
    ),
    /**
     * Comma-separated JSON-RPC endpoints for the `onchain-watcher` fallback adapter (ADR-0007
     * decision 2: "two independent RPC sources"). Unset = the adapter cannot be constructed and
     * checkout/reconciliation for this provider answers 503, exactly like unset R2 credentials do
     * for the `s3` storage driver.
     */
    ONCHAIN_WATCHER_RPC_URLS: optionalString,
    /** EVM chain id the `onchain-watcher` adapter pins to outside production (ADR-0007: Base Sepolia). */
    ONCHAIN_WATCHER_CHAIN_ID: optionalString.pipe(
      z.coerce.number<string | undefined>().int().positive().default(DEFAULT_BASE_SEPOLIA_CHAIN_ID),
    ),
    /** Confirmations required before a watched transfer counts as final (ADR-0007 decision 2). */
    ONCHAIN_WATCHER_CONFIRMATIONS: optionalString.pipe(
      z.coerce
        .number<string | undefined>()
        .int()
        .min(0)
        .max(64)
        .default(DEFAULT_ONCHAIN_CONFIRMATIONS),
    ),
    /**
     * Base Sepolia USDC ERC-20 contract address the watcher filters `Transfer` logs on. No default:
     * this is deliberately not guessed here - the operator must confirm the current official
     * address before setting it. Unset = the adapter cannot be constructed (503), same shape as
     * the other `onchain-watcher` / `request-network` configuration.
     */
    ONCHAIN_WATCHER_USDC_CONTRACT_ADDRESS: optionalString.pipe(evmAddressHex.optional()),

    /**
     * `fake` is the visibly labelled SIMULATION email adapter (M4, `@veilcommerce/email`); never
     * enabled in production. `http` is the real Resend-shaped adapter, implemented fully and
     * correctly against the documented API but never live-exercised in this environment (no
     * sandbox `EMAIL_API_KEY`) - the same OWNER-BLOCKED gap `PAYMENT_PROVIDER`'s non-`fake`
     * members carry.
     */
    EMAIL_PROVIDER: z.enum(['fake', 'http']).default('fake'),
    EMAIL_API_KEY: requiredString,
    EMAIL_FROM: z.email().default('no-reply@example.com'),

    MIDNIGHT_NETWORK_ID: midnightNetworkIdSchema.default('undeployed'),
    MIDNIGHT_NODE_URL: z.url({ protocol: /^(https?|wss?)$/ }),
    MIDNIGHT_INDEXER_URL: httpUrl,
    MIDNIGHT_INDEXER_WS_URL: wsUrl.optional(),
    MIDNIGHT_PROOF_SERVER_URL: httpUrl,
    MIDNIGHT_CONTRACT_ADDRESS: optionalString,
    ISSUER_SECRET_REF: requiredString,

    /**
     * Privacy-issuer internals (apps/privacy-issuer). The shared schema only types them; the issuer's
     * own `loadIssuerEnv()` adds the stricter rules (token >= 32 chars, secret ref must be a
     * reference, unconditional mainnet refusal). Unset token = issuer locked (503).
     */
    ISSUER_INTERNAL_TOKEN: optionalString,
    ISSUER_BIND_HOST: z.string().trim().min(1).default('127.0.0.1'),
    /**
     * Base URL apps/worker's `credential-issuance` queue uses to reach apps/privacy-issuer (M5,
     * docs/M5_DESIGN.md §3). Internal network only - never exposed to a browser. Default matches
     * `PRIVACY_ISSUER_PORT`'s own default; override both together if either changes.
     */
    PRIVACY_ISSUER_URL: httpUrl.default('http://127.0.0.1:4100'),

    /**
     * "Pay with Hushh - NIGHT on Midnight testnet" (`@veilcommerce/payments-hushh`). Test networks
     * only: `undeployed` (local devnet) or `preprod` (where Hushh is deployed); never preview, never
     * mainnet. NIGHT on these networks has no monetary value.
     */
    HUSHH_NETWORK: hushhNetworkSchema.default('undeployed'),
    /**
     * Indexer GraphQL endpoint the SERVER reads vault / registry state from. On preprod this URL
     * carries a Blockfrost project id (`?project_id=...`), so it is SERVER_ONLY and redacted.
     */
    HUSHH_INDEXER_URL: httpUrl.default('http://localhost:8088/api/v4/graphql'),
    HUSHH_INDEXER_WS_URL: wsUrl.default('ws://localhost:8088/api/v4/graphql/ws'),
    /** Optional overrides; empty = the vendored deployment addresses for HUSHH_NETWORK. */
    HUSHH_VAULT_ADDRESS: optionalString.pipe(contractAddressHex.optional()),
    HUSHH_REGISTRY_ADDRESS: optionalString.pipe(contractAddressHex.optional()),
    /** How long a Hushh invoice (commitment) stays payable before a late deposit is an exception. */
    HUSHH_INVOICE_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(1800),
  })
  .superRefine(requireS3Credentials);

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** Names that must never be exposed to a browser bundle or logged. */
export const SERVER_ONLY_KEYS = [
  'DATABASE_URL',
  'REDIS_URL',
  'ISSUER_INTERNAL_TOKEN',
  'SUPABASE_SERVICE_ROLE_KEY',
  'R2_ENDPOINT',
  'R2_BUCKET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  // HMAC key that authenticates the dev-only upload sink; a leak forges upload tokens (T17).
  'STORAGE_SINK_SECRET',
  'PAYMENT_API_KEY',
  'PAYMENT_WEBHOOK_SECRET',
  // Seals payment_accounts.secret_ref and orders.customer_email_encrypted (ADR-0013).
  'SECRET_ENCRYPTION_KEY',
  'EMAIL_API_KEY',
  'ISSUER_SECRET_REF',
  // May embed a Blockfrost project id as a query parameter on preprod.
  'HUSHH_INDEXER_URL',
  'HUSHH_INDEXER_WS_URL',
] as const satisfies readonly (keyof ServerEnv)[];

// ---------------------------------------------------------------------------
// API schema (apps/api, also hosted as a Vercel function inside apps/web). M1 design §2.
// ---------------------------------------------------------------------------

/**
 * The narrow environment the HTTP API needs. Every key here exists in `serverEnvSchema` with the
 * same rule, so a validated `ServerEnv` is assignable to `ApiEnv` (the worker/issuer keep the full
 * schema). Unknown variables are ignored, so `process.env` can be passed directly.
 */
export const apiEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_ENV: appEnvironmentSchema.default('local'),
    ALLOW_PRODUCTION_PAYMENTS: booleanString.default(false),
    LOG_LEVEL: logLevel.default('info'),

    /** CORS origin; the session cookie is `Secure` whenever this is https. */
    APP_BASE_URL: httpUrl,
    /** Fastify `trustProxy`; same rules as the server schema (default false; THREAT_MODEL T16/T19). */
    TRUST_PROXY: trustProxy.default(false),
    /** Global requests/minute per client IP (1..1000000, default 120); see {@link DEFAULT_RATE_LIMIT_MAX}. */
    RATE_LIMIT_MAX: optionalString.pipe(rateLimitMax),

    /** Restricted login (`veilcommerce_api`) outside APP_ENV=local; see RUNBOOK §10.2. */
    DATABASE_URL: postgresUrl,
    /** Optional: when unset `/ready` reports `redis: "not-configured"` and skips the Redis probe. */
    REDIS_URL: optionalString.pipe(redisUrl.optional()),
    /** Server-side session lifetime in hours (1..720, default 720 = 30 days). */
    SESSION_TTL_HOURS: sessionTtlHours,

    /**
     * Private asset storage (ADR-0012, M2 design §4). Every parser below is IDENTICAL to the
     * `serverEnvSchema` entry of the same name; `env.test.ts` compares both schemas key by key over
     * the same source, so a drift here is a test failure, not a latent bug. The API needs the whole
     * group because it issues upload intents, verifies bytes at `complete` and (for `fs`/`memory`)
     * hosts the sink route itself.
     */
    STORAGE_DRIVER: storageDriverSchema.default(DEFAULT_STORAGE_DRIVER),
    STORAGE_FS_ROOT: optionalString.pipe(storageFsRoot.default(DEFAULT_STORAGE_FS_ROOT)),
    STORAGE_SINK_SECRET: optionalString.pipe(storageSinkSecret.optional()),
    MAX_ASSET_BYTES: optionalString.pipe(
      byteCeiling(MAX_ASSET_BYTES_CEILING).default(MAX_ASSET_BYTES_CEILING),
    ),
    MAX_SINK_UPLOAD_BYTES: optionalString.pipe(
      byteCeiling(MAX_SINK_UPLOAD_BYTES_CEILING).default(MAX_SINK_UPLOAD_BYTES_CEILING),
    ),
    R2_ENDPOINT: optionalString.pipe(httpUrl.optional()),
    R2_BUCKET: optionalString,
    R2_ACCESS_KEY_ID: optionalString,
    R2_SECRET_ACCESS_KEY: optionalString,
    R2_REGION: optionalString.pipe(r2Region.default(DEFAULT_R2_REGION)),

    MIDNIGHT_NETWORK_ID: midnightNetworkIdSchema.default('undeployed'),
    /** Credential routes read the deployed purchase-entitlement contract and its indexer (M5). */
    MIDNIGHT_CONTRACT_ADDRESS: optionalString,
    MIDNIGHT_INDEXER_URL: httpUrl.optional(),
    MIDNIGHT_INDEXER_WS_URL: wsUrl.optional(),
    HUSHH_NETWORK: hushhNetworkSchema.default('undeployed'),
    /**
     * The `hushh` payment adapter's chain access (M3 wiring, ADR-0009 follow-up). Same defaults
     * and validators as `serverEnvSchema`'s entries of the same name; `env.test.ts` pins them
     * equal. On preprod `HUSHH_INDEXER_URL` carries a Blockfrost project id, so it is SERVER_ONLY.
     */
    HUSHH_INDEXER_URL: httpUrl.default('http://localhost:8088/api/v4/graphql'),
    HUSHH_INDEXER_WS_URL: wsUrl.default('ws://localhost:8088/api/v4/graphql/ws'),
    HUSHH_VAULT_ADDRESS: optionalString.pipe(contractAddressHex.optional()),
    HUSHH_REGISTRY_ADDRESS: optionalString.pipe(contractAddressHex.optional()),
    HUSHH_INVOICE_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(1800),
    PAYMENT_PROVIDER: paymentProviderSchema.default('fake'),
    /**
     * Payment adapters and the checkout/webhook/payment-account routes (M3). Unlike
     * `serverEnvSchema` (the full-app schema, where these have long been `requiredString`), the
     * API schema keeps the "needs only APP_BASE_URL and DATABASE_URL, everything else defaults"
     * rule the storage group already set (ADR-0012): each is optional here, and an unset one
     * means the dependent route answers 503 naming the variable, exactly like unset
     * `STORAGE_SINK_SECRET` does for uploads - never a boot-time failure.
     */
    PAYMENT_API_KEY: optionalString,
    PAYMENT_WEBHOOK_SECRET: optionalString,
    SECRET_ENCRYPTION_KEY: optionalString.pipe(storageSinkSecret.optional()),
    REQUEST_NETWORK_API_BASE_URL: optionalString.pipe(
      httpUrl.default(DEFAULT_REQUEST_NETWORK_API_BASE_URL),
    ),
    REQUEST_NETWORK_CHAIN_ID: optionalString.pipe(
      z.coerce.number<string | undefined>().int().positive().default(DEFAULT_SEPOLIA_CHAIN_ID),
    ),
    ONCHAIN_WATCHER_RPC_URLS: optionalString,
    ONCHAIN_WATCHER_CHAIN_ID: optionalString.pipe(
      z.coerce.number<string | undefined>().int().positive().default(DEFAULT_BASE_SEPOLIA_CHAIN_ID),
    ),
    ONCHAIN_WATCHER_CONFIRMATIONS: optionalString.pipe(
      z.coerce
        .number<string | undefined>()
        .int()
        .min(0)
        .max(64)
        .default(DEFAULT_ONCHAIN_CONFIRMATIONS),
    ),
    ONCHAIN_WATCHER_USDC_CONTRACT_ADDRESS: optionalString.pipe(evmAddressHex.optional()),
  })
  .superRefine(requireS3Credentials);

export type ApiEnv = z.infer<typeof apiEnvSchema>;

/**
 * The subset of {@link SERVER_ONLY_KEYS} that appears in the API env; redacted by `redactApiEnv`.
 * This list MUST equal exactly `SERVER_ONLY_KEYS` intersected with `keys(apiEnvSchema.shape)`;
 * `env.test.ts` asserts it, so adding a secret to one list only is a test failure.
 */
export const API_SERVER_ONLY_KEYS = [
  'DATABASE_URL',
  'REDIS_URL',
  'R2_ENDPOINT',
  'R2_BUCKET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'STORAGE_SINK_SECRET',
  'PAYMENT_API_KEY',
  'PAYMENT_WEBHOOK_SECRET',
  'SECRET_ENCRYPTION_KEY',
  'HUSHH_INDEXER_URL',
  'HUSHH_INDEXER_WS_URL',
] as const satisfies readonly Extract<keyof ApiEnv, (typeof SERVER_ONLY_KEYS)[number]>[];

// ---------------------------------------------------------------------------
// Public schema (Next.js browser bundle). Only NEXT_PUBLIC_* names, no secrets.
// ---------------------------------------------------------------------------

export const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_ENV: appEnvironmentSchema.default('local'),
  NEXT_PUBLIC_APP_BASE_URL: httpUrl,
  /**
   * Absolute http(s) URL of a separately hosted API. Optional (an empty string counts as unset):
   * when absent the web app calls the same-origin `/api` path, where apps/web hosts the Fastify
   * instance as a Vercel function (M1 design §1, ADR-0010).
   */
  NEXT_PUBLIC_API_BASE_URL: optionalString.pipe(httpUrl.optional()),
  /**
   * Reserved for a future Supabase identity provider (ADR-0011). M1 ships built-in accounts, so
   * nothing in apps/web reads them; they stay optional so env-less builds such as Vercel keep working.
   */
  NEXT_PUBLIC_SUPABASE_URL: httpUrl.optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: optionalString,
  NEXT_PUBLIC_MIDNIGHT_NETWORK_ID: midnightNetworkIdSchema.default('undeployed'),
  NEXT_PUBLIC_MIDNIGHT_CONTRACT_ADDRESS: optionalString,
  /** Network the "Pay with Hushh" checkout island must find the buyer's wallet on (never mainnet). */
  NEXT_PUBLIC_HUSHH_NETWORK: hushhNetworkSchema.default('undeployed'),
  /** Public base path the island fetches the compiled Hushh zk assets (prover keys, zkir) from. */
  NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE: z
    .string()
    .trim()
    .regex(/^(\/[^\s?#]*|https?:\/\/[^\s?#]+)$/, 'must be an absolute path or an http(s) URL')
    .default('/hushh/zk'),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type EnvScope = 'server' | 'api' | 'public';

export class EnvValidationError extends Error {
  override readonly name = 'EnvValidationError';
  constructor(
    readonly scope: EnvScope,
    readonly issues: ReadonlyArray<{ path: string; message: string }>,
  ) {
    super(formatIssues(scope, issues));
  }
}

export class ProductionMoneyGuardError extends Error {
  override readonly name = 'ProductionMoneyGuardError';
  constructor(readonly reasons: readonly string[]) {
    super(
      `Refusing to start with production-money settings:\n${reasons
        .map((reason) => `  - ${reason}`)
        .join('\n')}\n` +
        'Live payment providers need APP_ENV=production AND ALLOW_PRODUCTION_PAYMENTS=true, and only after legal, provider and security gates pass. ' +
        'Midnight mainnet cannot be enabled by configuration in the MVP.',
    );
  }
}

function formatIssues(
  scope: EnvScope,
  issues: ReadonlyArray<{ path: string; message: string }>,
): string {
  const lines = issues.map((issue) => `  - ${issue.path}: ${issue.message}`);
  return `Invalid ${scope} environment (${issues.length} problem${issues.length === 1 ? '' : 's'}):\n${lines.join('\n')}`;
}

function toIssues(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)',
    message:
      issue.code === 'invalid_type' && issue.input === undefined
        ? 'missing required variable'
        : issue.message,
  }));
}

// ---------------------------------------------------------------------------
// Guard: refuse mainnet / live payments unless explicitly and doubly opted in.
// ---------------------------------------------------------------------------

export interface MoneyGuardInput {
  APP_ENV: AppEnvironment;
  ALLOW_PRODUCTION_PAYMENTS: boolean;
  MIDNIGHT_NETWORK_ID: string;
  PAYMENT_PROVIDER?: PaymentProvider | undefined;
  /** Hushh settlement network; refused unconditionally when it contains "mainnet". */
  HUSHH_NETWORK?: string | undefined;
}

/**
 * Returns the list of violations (empty when the configuration is acceptable).
 *
 * Rules:
 *  1. A Midnight network id containing "mainnet" is refused UNCONDITIONALLY. No flag combination
 *     enables it; enabling mainnet is a deliberate code + ADR change after the MVP.
 *  2. ALLOW_PRODUCTION_PAYMENTS=true outside APP_ENV=production is itself a violation (it would
 *     silently arm live payments in a sandbox).
 *  3. A non-fake payment provider in APP_ENV=production requires ALLOW_PRODUCTION_PAYMENTS=true.
 *  4. The "fake" simulation adapter is never allowed in APP_ENV=production.
 *  5. HUSHH_NETWORK containing "mainnet" is refused exactly like rule 1 (the schema already rejects
 *     it; this keeps the guard self-contained for callers that pass values from elsewhere).
 */
export function productionMoneyViolations(input: MoneyGuardInput): string[] {
  const reasons: string[] = [];

  if (isMainnetNetworkId(input.MIDNIGHT_NETWORK_ID)) {
    reasons.push(
      `MIDNIGHT_NETWORK_ID="${input.MIDNIGHT_NETWORK_ID}" targets mainnet: ${MAINNET_REFUSED_REASON}`,
    );
  }

  if (input.HUSHH_NETWORK !== undefined && isMainnetNetworkId(input.HUSHH_NETWORK)) {
    reasons.push(
      `HUSHH_NETWORK="${input.HUSHH_NETWORK}" targets mainnet: ${MAINNET_REFUSED_REASON}`,
    );
  }

  if (input.ALLOW_PRODUCTION_PAYMENTS && input.APP_ENV !== 'production') {
    reasons.push(
      `ALLOW_PRODUCTION_PAYMENTS=true is only valid when APP_ENV=production (got "${input.APP_ENV}")`,
    );
  }

  if (input.PAYMENT_PROVIDER !== undefined && input.APP_ENV === 'production') {
    if (input.PAYMENT_PROVIDER === 'fake') {
      reasons.push('PAYMENT_PROVIDER="fake" (simulation) is not permitted in APP_ENV=production');
    } else if (!input.ALLOW_PRODUCTION_PAYMENTS) {
      reasons.push(
        `PAYMENT_PROVIDER="${input.PAYMENT_PROVIDER}" in APP_ENV=production requires ALLOW_PRODUCTION_PAYMENTS=true`,
      );
    }
  }

  return reasons;
}

/** Throws {@link ProductionMoneyGuardError} if any violation exists. */
export function assertNoProductionMoney(input: MoneyGuardInput): void {
  const reasons = productionMoneyViolations(input);
  if (reasons.length > 0) {
    throw new ProductionMoneyGuardError(reasons);
  }
}

// ---------------------------------------------------------------------------
// Guard: refuse a non-durable storage driver outside local development and tests.
// ---------------------------------------------------------------------------

/** Reason string used wherever a non-durable driver is refused; stable for tests and docs. */
export const NON_DURABLE_STORAGE_REFUSED_REASON =
  'a deployment that stored merchant files on a function’s ephemeral disk would lose them at the next cold start, silently (M2 design §2.4, ADR-0012 decision 5). Set STORAGE_DRIVER=s3 and supply R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY';

export interface StorageGuardInput {
  APP_ENV: AppEnvironment;
  /** `test` counts as a development environment (vitest sets it; APP_ENV has no `test` member). */
  NODE_ENV?: 'development' | 'test' | 'production' | undefined;
  STORAGE_DRIVER: StorageDriver;
}

/**
 * Returns the list of violations (empty when the storage configuration is acceptable).
 *
 * The only rule: a non-durable driver (`memory`, `fs`) is allowed ONLY when `APP_ENV=local` or
 * `NODE_ENV=test`. This mirrors how `packages/payments-hushh` gates its simulator on
 * `allowSimulation && APP_ENV === 'local'`, and like that gate it is written twice: once here (a
 * pure function over a plain input, so it is testable without a driver) and once in
 * `createStorage()` in `@veilcommerce/storage`, which calls {@link assertDurableStorage}.
 *
 * It is deliberately NOT wired into {@link loadServerEnv} / {@link loadApiEnv}: `STORAGE_DRIVER`
 * defaults to `fs`, so refusing at load time would stop a sandbox deployment from booting at all,
 * while M2 design §2.4 requires only the asset routes to fail (503) with the rest of the API intact.
 */
export function nonDurableStorageViolations(input: StorageGuardInput): string[] {
  if (isDurableStorageDriver(input.STORAGE_DRIVER)) return [];
  if (input.APP_ENV === 'local' || input.NODE_ENV === 'test') return [];
  return [
    `STORAGE_DRIVER="${input.STORAGE_DRIVER}" is not durable and is only allowed with APP_ENV=local or NODE_ENV=test (got APP_ENV="${input.APP_ENV}", NODE_ENV="${input.NODE_ENV ?? '(unset)'}"): ${NON_DURABLE_STORAGE_REFUSED_REASON}`,
  ];
}

export class NonDurableStorageError extends Error {
  override readonly name = 'NonDurableStorageError';
  constructor(readonly reasons: readonly string[]) {
    super(
      `Refusing to use a non-durable storage driver:\n${reasons
        .map((reason) => `  - ${reason}`)
        .join('\n')}`,
    );
  }
}

/** Throws {@link NonDurableStorageError} if the driver is not durable enough for this APP_ENV. */
export function assertDurableStorage(input: StorageGuardInput): void {
  const reasons = nonDurableStorageViolations(input);
  if (reasons.length > 0) {
    throw new NonDurableStorageError(reasons);
  }
}

// ---------------------------------------------------------------------------
// Loaders
// ---------------------------------------------------------------------------

export type EnvSource = Record<string, string | undefined>;

export interface LoadOptions {
  /** Skip the production-money guard (tests only; defaults to false). */
  skipMoneyGuard?: boolean;
}

/**
 * Parse and validate the server environment. Throws {@link EnvValidationError} with every
 * problem listed, then {@link ProductionMoneyGuardError} if the money guard fails.
 */
export function loadServerEnv(
  source: EnvSource = process.env,
  options: LoadOptions = {},
): ServerEnv {
  const parsed = serverEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new EnvValidationError('server', toIssues(parsed.error));
  }
  if (!options.skipMoneyGuard) {
    assertNoProductionMoney(parsed.data);
  }
  return parsed.data;
}

/**
 * Parse and validate the narrow HTTP API environment (M1 design §2). Same failure modes as
 * {@link loadServerEnv}: {@link EnvValidationError} (scope `api`) listing every problem, then
 * {@link ProductionMoneyGuardError} for mainnet / live-payment settings. Unlike the server schema
 * it does not require Redis, R2, email, Midnight node or issuer settings.
 */
export function loadApiEnv(source: EnvSource = process.env, options: LoadOptions = {}): ApiEnv {
  const parsed = apiEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new EnvValidationError('api', toIssues(parsed.error));
  }
  if (!options.skipMoneyGuard) {
    assertNoProductionMoney(parsed.data);
  }
  return parsed.data;
}

/**
 * Parse and validate the public (browser-safe) environment. Refuses a mainnet network id
 * unconditionally, mirroring the server guard without needing secrets.
 */
export function loadPublicEnv(
  source: EnvSource = process.env,
  options: LoadOptions = {},
): PublicEnv {
  const parsed = publicEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new EnvValidationError('public', toIssues(parsed.error));
  }
  if (!options.skipMoneyGuard) {
    const reasons: string[] = [];
    if (isMainnetNetworkId(parsed.data.NEXT_PUBLIC_MIDNIGHT_NETWORK_ID)) {
      reasons.push(
        `NEXT_PUBLIC_MIDNIGHT_NETWORK_ID="${parsed.data.NEXT_PUBLIC_MIDNIGHT_NETWORK_ID}" targets mainnet: ${MAINNET_REFUSED_REASON}`,
      );
    }
    if (isMainnetNetworkId(parsed.data.NEXT_PUBLIC_HUSHH_NETWORK)) {
      reasons.push(
        `NEXT_PUBLIC_HUSHH_NETWORK="${parsed.data.NEXT_PUBLIC_HUSHH_NETWORK}" targets mainnet: ${MAINNET_REFUSED_REASON}`,
      );
    }
    if (reasons.length > 0) throw new ProductionMoneyGuardError(reasons);
  }
  return parsed.data;
}

export type RedactedEnv = Record<string, string | number | boolean | string[] | undefined>;

function redactKeys(env: Record<string, unknown>, keys: readonly string[]): RedactedEnv {
  const out: RedactedEnv = {};
  for (const [key, value] of Object.entries(env)) {
    out[key] =
      keys.includes(key) && value !== undefined
        ? '[redacted]'
        : (value as string | number | boolean | string[] | undefined);
  }
  return out;
}

/**
 * Redact server-only values for safe logging of the effective configuration.
 */
export function redactServerEnv(env: ServerEnv): RedactedEnv {
  return redactKeys(env, SERVER_ONLY_KEYS);
}

/**
 * Redact the API environment for logging. Uses the full {@link SERVER_ONLY_KEYS} list so a key that
 * is secret for the server can never be printed by the API, whichever schema produced it.
 */
export function redactApiEnv(env: ApiEnv): RedactedEnv {
  return redactKeys(env, SERVER_ONLY_KEYS);
}
