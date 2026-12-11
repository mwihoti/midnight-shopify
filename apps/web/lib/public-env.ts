import { loadPublicEnv, type PublicEnv } from '@veilcommerce/config';

/**
 * Browser-safe environment for the web app (plan section 11).
 *
 * Only `NEXT_PUBLIC_*` names are read here, and each one is referenced literally so Next.js can
 * inline the values into the client bundle at build time. Server-only variables (DATABASE_URL,
 * provider keys, ISSUER_SECRET_REF, ...) are never imported by apps/web; server components that
 * need them in later milestones must call `loadServerEnv` from a server-only module.
 */
export type { PublicEnv };
export type PublicEnvSource = Record<string, string | undefined>;

export function readPublicEnvSource(): PublicEnvSource {
  return {
    NEXT_PUBLIC_APP_ENV: process.env.NEXT_PUBLIC_APP_ENV,
    NEXT_PUBLIC_APP_BASE_URL: process.env.NEXT_PUBLIC_APP_BASE_URL,
    NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_MIDNIGHT_NETWORK_ID: process.env.NEXT_PUBLIC_MIDNIGHT_NETWORK_ID,
    NEXT_PUBLIC_MIDNIGHT_CONTRACT_ADDRESS: process.env.NEXT_PUBLIC_MIDNIGHT_CONTRACT_ADDRESS,
    NEXT_PUBLIC_HUSHH_NETWORK: process.env.NEXT_PUBLIC_HUSHH_NETWORK,
    NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE: process.env.NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE,
  };
}

/** Validate an explicit source. Throws `EnvValidationError` / `ProductionMoneyGuardError`. */
export function parsePublicEnv(source: PublicEnvSource): PublicEnv {
  return loadPublicEnv(source);
}

let cached: PublicEnv | undefined;

/**
 * Validated public env, cached per process (per bundle in the browser). Fails fast with every
 * problem listed, which is the plan's "validate all configuration at startup" rule applied to the
 * web app.
 */
export function getPublicEnv(): PublicEnv {
  cached ??= parsePublicEnv(readPublicEnvSource());
  return cached;
}

/** Test hook: forget the cached value. */
export function resetPublicEnvCache(): void {
  cached = undefined;
}

/** Human-readable label for the configured Midnight network, always marked non-production. */
export function describeMidnightNetwork(env: Pick<PublicEnv, 'NEXT_PUBLIC_MIDNIGHT_NETWORK_ID'>) {
  const id = env.NEXT_PUBLIC_MIDNIGHT_NETWORK_ID;
  const label = id === 'undeployed' ? 'undeployed (local devnet)' : id;
  return `Midnight ${label} · testnet only`;
}
