/**
 * Build-time defaults for a Vercel deployment of the web app.
 *
 * Vercel does not ship the repo-root `.env`, so without this every `next build` there fails with
 * `EnvValidationError: Invalid public environment` (NEXT_PUBLIC_APP_BASE_URL missing). Vercel does
 * expose the deployment URL and target, which is enough to derive honest defaults:
 *
 * - `NEXT_PUBLIC_APP_BASE_URL`: `https://` + VERCEL_PROJECT_PRODUCTION_URL for production, else the
 *   branch URL, else the deployment URL.
 * - `NEXT_PUBLIC_APP_ENV` / `APP_ENV`: `sandbox`. A Vercel URL is public, so developer-only routes
 *   (`/dev/*`) and local-only behaviour must stay off unless the operator sets `local` on purpose.
 *
 * Variables already present (Vercel project settings, `apps/web/.env*`) always win. Pure: called from
 * next.config.ts with `process.env` and unit-tested with plain objects.
 */
export type EnvRecord = Record<string, string | undefined>;

export interface VercelDefaults {
  readonly NEXT_PUBLIC_APP_BASE_URL?: string;
  readonly NEXT_PUBLIC_APP_ENV?: string;
  readonly APP_ENV?: string;
}

export const VERCEL_DEFAULT_APP_ENV = 'sandbox';

function present(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** True when running inside a Vercel build or function (Vercel sets `VERCEL=1`). */
export function isVercel(env: EnvRecord): boolean {
  return env['VERCEL'] === '1' || present(env['VERCEL_ENV']);
}

/** The public URL of this deployment, or undefined when Vercel did not provide one. */
export function vercelDeploymentUrl(env: EnvRecord): string | undefined {
  const host =
    (env['VERCEL_ENV'] === 'production' ? env['VERCEL_PROJECT_PRODUCTION_URL'] : undefined) ??
    env['VERCEL_BRANCH_URL'] ??
    env['VERCEL_URL'];
  if (!present(host)) return undefined;
  const trimmed = host.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/**
 * Defaults to apply (only the keys that are missing from `env`). Empty when not on Vercel.
 */
export function deriveVercelDefaults(env: EnvRecord): VercelDefaults {
  if (!isVercel(env)) return {};
  const out: { -readonly [K in keyof VercelDefaults]: VercelDefaults[K] } = {};
  if (!present(env['NEXT_PUBLIC_APP_BASE_URL'])) {
    const url = vercelDeploymentUrl(env);
    if (url !== undefined) out.NEXT_PUBLIC_APP_BASE_URL = url;
  }
  if (!present(env['NEXT_PUBLIC_APP_ENV'])) out.NEXT_PUBLIC_APP_ENV = VERCEL_DEFAULT_APP_ENV;
  if (!present(env['APP_ENV'])) out.APP_ENV = VERCEL_DEFAULT_APP_ENV;
  return out;
}

/** Apply `deriveVercelDefaults` to a mutable env (process.env); returns the keys that were set. */
export function applyVercelDefaults(env: EnvRecord): string[] {
  const defaults = deriveVercelDefaults(env);
  const applied: string[] = [];
  for (const [key, value] of Object.entries(defaults)) {
    if (value === undefined) continue;
    env[key] = value;
    applied.push(key);
  }
  return applied;
}
