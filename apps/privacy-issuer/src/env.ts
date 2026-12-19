/**
 * Issuer-specific environment on top of the shared server schema (plan sections 7 and 11).
 *
 * Extra rules enforced here, beyond `loadServerEnv()`:
 *  - ISSUER_SECRET_REF must look like a *reference* into secret storage (scheme://path, ARN,
 *    GCP resource path). Anything that looks like raw key material (hex, a mnemonic, an inline
 *    scheme) is refused so a seed can never be pasted into an env file "just for now".
 *  - Mainnet is refused unconditionally, regardless of APP_ENV / ALLOW_PRODUCTION_PAYMENTS. The
 *    MVP issuer never signs for mainnet (plan section 7: "Mainnet is out of scope").
 *  - ISSUER_INTERNAL_TOKEN (shared secret for API -> issuer calls) must be >= 32 chars when set and
 *    must not look like a template placeholder (PLACEHOLDER / CHANGE_ME / example ...), so copying
 *    `.env.example` can never unlock the issuer with a publicly known value.
 *  - ISSUER_BIND_HOST defaults to 127.0.0.1 (loopback only).
 */
import {
  EnvValidationError,
  isMainnetNetworkId,
  loadServerEnv,
  type EnvSource,
  type LoadOptions,
  type ServerEnv,
} from '@veilcommerce/config';
import { z } from 'zod';

export const INTERNAL_TOKEN_MIN_LENGTH = 32;
export const DEFAULT_BIND_HOST = '127.0.0.1';
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);

// ---------------------------------------------------------------------------
// ISSUER_SECRET_REF: a pointer, never the key
// ---------------------------------------------------------------------------

const SCHEME_REF = /^([a-z][a-z0-9+.-]*):\/\/(.+)$/i;
const AWS_ARN = /^arn:aws:(kms|secretsmanager):/i;
const GCP_RESOURCE = /^projects\/[^/]+\/(secrets|locations)\//i;

/** Schemes that advertise inline material; refused outright. */
const INLINE_SCHEMES: ReadonlySet<string> = new Set([
  'raw',
  'inline',
  'plain',
  'plaintext',
  'seed',
  'mnemonic',
  'hex',
  'base64',
  'key',
  'data',
]);

const HEX_BLOB = /^(0x)?[0-9a-f]{48,}$/i;
const BASE64_BLOB = /^[A-Za-z0-9+/]{40,}={0,2}$/;

export function looksLikeRawSecret(value: string): string | undefined {
  const words = value.trim().split(/\s+/);
  if (words.length >= 12) {
    return 'looks like a mnemonic phrase (12+ words)';
  }
  const body = SCHEME_REF.exec(value)?.[2] ?? value;
  if (HEX_BLOB.test(value) || HEX_BLOB.test(body)) {
    return 'looks like raw hex key material';
  }
  if (!SCHEME_REF.test(value) && BASE64_BLOB.test(value)) {
    return 'looks like raw base64 key material';
  }
  return undefined;
}

export function isSecretReference(value: string): boolean {
  const scheme = SCHEME_REF.exec(value)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    return !INLINE_SCHEMES.has(scheme);
  }
  return AWS_ARN.test(value) || GCP_RESOURCE.test(value);
}

export const issuerSecretRefSchema = z
  .string()
  .trim()
  .min(1, 'must not be empty')
  .max(1024)
  .superRefine((value, ctx) => {
    const raw = looksLikeRawSecret(value);
    if (raw !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: `must be a reference into secret storage, not key material (${raw})`,
      });
      return;
    }
    if (!isSecretReference(value)) {
      ctx.addIssue({
        code: 'custom',
        message:
          'must be a secret-storage reference such as vault://path, local-dev://name, arn:aws:kms:... or projects/<p>/secrets/<s>',
      });
    }
  });

/**
 * Show only the scheme and a short tail so operators can tell which key is configured without
 * the full path ending up in logs or HTTP responses.
 */
export function redactKeyRef(ref: string): string {
  const match = SCHEME_REF.exec(ref);
  const scheme = match?.[1];
  const body = match?.[2] ?? ref;
  const tail = body.length > 8 ? body.slice(-4) : '';
  return scheme !== undefined ? `${scheme}://***${tail}` : `***${tail}`;
}

// ---------------------------------------------------------------------------
// Schema and loader
// ---------------------------------------------------------------------------

/**
 * Markers of a copied template value. The token is validated by nothing but this process, so a
 * committed placeholder that merely satisfies the length rule would silently "unlock" the issuer
 * for anyone who read the repository. Matched case-insensitively.
 */
export const PLACEHOLDER_TOKEN_PATTERN = /placeholder|change[_-]?me|changeme|example|dummy|sample/i;

export function isPlaceholderToken(value: string): boolean {
  return PLACEHOLDER_TOKEN_PATTERN.test(value);
}

const optionalToken = z
  .string()
  .trim()
  .transform((value) => (value.length === 0 ? undefined : value))
  .optional()
  .refine((value) => value === undefined || value.length >= INTERNAL_TOKEN_MIN_LENGTH, {
    message: `must be at least ${INTERNAL_TOKEN_MIN_LENGTH} characters when set`,
  })
  .refine((value) => value === undefined || !isPlaceholderToken(value), {
    message:
      'looks like a template placeholder (contains PLACEHOLDER / CHANGE_ME / example ...); generate a real secret with `openssl rand -hex 32` or leave it unset to keep the issuer locked',
  });

const bindHost = z
  .string()
  .trim()
  .min(1)
  .regex(/^[A-Za-z0-9.:_-]+$/, 'must be an IP address or hostname')
  .default(DEFAULT_BIND_HOST);

const blankToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

export const issuerEnvSchema = z.object({
  ISSUER_SECRET_REF: issuerSecretRefSchema,
  /** Shared secret the API presents in `x-veilcommerce-internal-token`. Unset = issuer locked. */
  ISSUER_INTERNAL_TOKEN: optionalToken,
  /** Interface to bind. Loopback by default; anything else must sit behind a private network. */
  ISSUER_BIND_HOST: bindHost,
  /** Reference to the fee-paying wallet seed. Chain mode only (see `resolveChainSettings`). */
  MIDNIGHT_WALLET_SEED_REF: z.preprocess(blankToUndefined, issuerSecretRefSchema.optional()),
  /** Encrypts the issuer's private state store. Required in chain mode. */
  MIDNIGHT_PRIVATE_STATE_PASSWORD: z.preprocess(
    blankToUndefined,
    z.string().min(16).max(512).optional(),
  ),
});

export type IssuerOnlyEnv = z.infer<typeof issuerEnvSchema>;
export type IssuerEnv = ServerEnv & IssuerOnlyEnv;

export class IssuerMainnetRefusedError extends Error {
  override readonly name = 'IssuerMainnetRefusedError';
  constructor(detail: string) {
    super(
      `privacy-issuer refuses to start: ${detail}. Midnight mainnet is out of scope for the MVP issuer regardless of APP_ENV or ALLOW_PRODUCTION_PAYMENTS.`,
    );
  }
}

function hostMentionsMainnet(url: string | undefined): boolean {
  if (url === undefined) {
    return false;
  }
  try {
    return new URL(url).hostname.toLowerCase().includes('mainnet');
  } catch {
    return false;
  }
}

/** Throws if any Midnight setting points at mainnet. Exported for tests and for `index.ts`. */
export function assertIssuerNotMainnet(env: {
  MIDNIGHT_NETWORK_ID: string;
  MIDNIGHT_NODE_URL?: string | undefined;
  MIDNIGHT_INDEXER_URL?: string | undefined;
  MIDNIGHT_INDEXER_WS_URL?: string | undefined;
  MIDNIGHT_PROOF_SERVER_URL?: string | undefined;
}): void {
  if (isMainnetNetworkId(env.MIDNIGHT_NETWORK_ID)) {
    throw new IssuerMainnetRefusedError(`MIDNIGHT_NETWORK_ID="${env.MIDNIGHT_NETWORK_ID}"`);
  }
  for (const [name, url] of [
    ['MIDNIGHT_NODE_URL', env.MIDNIGHT_NODE_URL],
    ['MIDNIGHT_INDEXER_URL', env.MIDNIGHT_INDEXER_URL],
    ['MIDNIGHT_INDEXER_WS_URL', env.MIDNIGHT_INDEXER_WS_URL],
    ['MIDNIGHT_PROOF_SERVER_URL', env.MIDNIGHT_PROOF_SERVER_URL],
  ] as const) {
    if (hostMentionsMainnet(url)) {
      throw new IssuerMainnetRefusedError(`${name} host looks like a mainnet endpoint`);
    }
  }
}

/**
 * Validate the complete issuer environment. Order: shared server schema (with its production
 * money guard), then issuer extras, then the unconditional mainnet refusal.
 */
export function loadIssuerEnv(
  source: EnvSource = process.env,
  options: LoadOptions = {},
): IssuerEnv {
  const server = loadServerEnv(source, options);
  const extra = issuerEnvSchema.safeParse(source);
  if (!extra.success) {
    throw new EnvValidationError(
      'server',
      extra.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)',
        message: issue.message,
      })),
    );
  }
  const env: IssuerEnv = { ...server, ...extra.data };
  assertIssuerNotMainnet(env);
  return env;
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}
