/**
 * Environment source for the in-process API instance (M1 design §2).
 *
 * `loadApiEnv` needs `APP_BASE_URL` and `DATABASE_URL`. Locally both come from the repo-root
 * `.env` that `next.config.ts` loads into `process.env`. On Vercel the function does not execute
 * `next.config.ts`, so only project variables and the platform's own `VERCEL*` variables exist at
 * runtime; `DATABASE_URL` MUST be a project variable, and the rest is derived here exactly like
 * the web app derives its public env (`lib/vercel-env.ts`):
 *
 * - `APP_ENV` defaults to `sandbox` on Vercel (public URL => never `local`);
 * - `APP_BASE_URL` falls back to `NEXT_PUBLIC_APP_BASE_URL` (the value Next inlined at build
 *   time, passed in by the caller as `inlinedPublicAppBaseUrl`), then to the Vercel deployment URL.
 *
 * Nothing here is a placeholder: every derived value describes the deployment it runs in.
 * Variables that are already present always win. Pure; `process.env` is passed in.
 */
import { deriveVercelDefaults, type EnvRecord } from '../vercel-env';

export interface ApiEnvSourceOptions {
  /**
   * `process.env.NEXT_PUBLIC_APP_BASE_URL` read with that literal expression by the caller so
   * Next inlines the build-time value (a dynamic `env[key]` lookup would not be inlined).
   */
  inlinedPublicAppBaseUrl?: string | undefined;
}

function present(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** `process.env` plus the Vercel-derived defaults, ready for `loadApiEnv`. */
export function apiEnvSource(env: EnvRecord, options: ApiEnvSourceOptions = {}): EnvRecord {
  const out: EnvRecord = { ...env, ...deriveVercelDefaults(env) };
  if (!present(out['APP_BASE_URL'])) {
    const fallback = [options.inlinedPublicAppBaseUrl, out['NEXT_PUBLIC_APP_BASE_URL']].find(
      present,
    );
    if (fallback !== undefined) out['APP_BASE_URL'] = fallback;
  }
  return out;
}
