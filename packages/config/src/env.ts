/**
 * Environment schema and startup validation for VeilCommerce (plan section 11).
 *
 * - `serverEnvSchema` / `loadServerEnv()`  : everything a worker/issuer process needs (the full set).
 * - `apiEnvSchema` / `loadApiEnv()`        : the narrow subset the HTTP API needs (M1 design §2); it
 *                                            also runs as a Vercel function, where Redis, R2, email
 *                                            and Midnight node settings do not exist.
 * - `publicEnvSchema` / `loadPublicEnv()`  : the NEXT_PUBLIC_* subset safe for browser bundles.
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
export const PAYMENT_PROVIDERS = ['fake', 'coinbase', 'btcpay', 'hushh'] as const;
export const paymentProviderSchema = z.enum(PAYMENT_PROVIDERS);
export type PaymentProvider = z.infer<typeof paymentProviderSchema>;

/**
 * Midnight networks the vendored Hushh contracts are deployed on. `preview` is deliberately NOT
 * accepted (Hushh is not deployed there) and nothing containing "mainnet" ever is: the enum is
 * the first refusal, `productionMoneyViolations()` the second. The default is the local devnet.
 */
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
// Server schema (API, worker, privacy-issuer). Never ship these to the browser.
// ---------------------------------------------------------------------------

export const serverEnvSchema = z.object({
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
  PRIVACY_ISSUER_PORT: port.default(4100),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),

  DATABASE_URL: postgresUrl,
  REDIS_URL: redisUrl,
  /** Session lifetime; typed here too so `ServerEnv` stays a superset of `ApiEnv`. */
  SESSION_TTL_HOURS: sessionTtlHours,

  SUPABASE_URL: httpUrl,
  SUPABASE_ANON_KEY: requiredString,
  SUPABASE_SERVICE_ROLE_KEY: requiredString,

  R2_ENDPOINT: httpUrl,
  R2_BUCKET: requiredString,
  R2_ACCESS_KEY_ID: requiredString,
  R2_SECRET_ACCESS_KEY: requiredString,

  PAYMENT_PROVIDER: paymentProviderSchema.default('fake'),
  PAYMENT_API_KEY: requiredString,
  PAYMENT_WEBHOOK_SECRET: requiredString,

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
});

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
  'PAYMENT_API_KEY',
  'PAYMENT_WEBHOOK_SECRET',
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
export const apiEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: appEnvironmentSchema.default('local'),
  ALLOW_PRODUCTION_PAYMENTS: booleanString.default(false),
  LOG_LEVEL: logLevel.default('info'),

  /** CORS origin; the session cookie is `Secure` whenever this is https. */
  APP_BASE_URL: httpUrl,
  /** Fastify `trustProxy`; same rules as the server schema (default false; THREAT_MODEL T16/T19). */
  TRUST_PROXY: trustProxy.default(false),

  /** Restricted login (`veilcommerce_api`) outside APP_ENV=local; see RUNBOOK §10.2. */
  DATABASE_URL: postgresUrl,
  /** Optional: when unset `/ready` reports `redis: "not-configured"` and skips the Redis probe. */
  REDIS_URL: optionalString.pipe(redisUrl.optional()),
  /** Server-side session lifetime in hours (1..720, default 720 = 30 days). */
  SESSION_TTL_HOURS: sessionTtlHours,

  MIDNIGHT_NETWORK_ID: midnightNetworkIdSchema.default('undeployed'),
  HUSHH_NETWORK: hushhNetworkSchema.default('undeployed'),
  PAYMENT_PROVIDER: paymentProviderSchema.default('fake'),
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;

/** The subset of {@link SERVER_ONLY_KEYS} that appears in the API env; redacted by `redactApiEnv`. */
export const API_SERVER_ONLY_KEYS = [
  'DATABASE_URL',
  'REDIS_URL',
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
