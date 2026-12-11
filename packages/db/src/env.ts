/**
 * Minimal env access for the db CLI scripts and tests. Only DATABASE_URL is needed here, so we
 * do not require the full server schema (CI migrations run with just this variable).
 * Loads the repo-root .env for local development; real deployments inject variables directly.
 */
import { resolve } from 'node:path';

import { config as loadDotenv } from 'dotenv';

export const REPO_ROOT = resolve(import.meta.dirname, '../../..');

/** Mirrors `.env.example` and `infra/docker-compose.yml` (dev-only credentials). */
export const DEFAULT_LOCAL_DATABASE_URL =
  'postgres://veilcommerce:veilcommerce@localhost:5432/veilcommerce';

export function loadDatabaseUrl(options: { allowDefault?: boolean } = {}): string {
  loadDotenv({ path: resolve(REPO_ROOT, '.env'), quiet: true });
  const url = process.env.DATABASE_URL;
  if (url && url.length > 0) {
    if (!/^postgres(ql)?:\/\//.test(url)) {
      throw new Error('DATABASE_URL must start with postgres:// or postgresql://');
    }
    return url;
  }
  if (options.allowDefault) return DEFAULT_LOCAL_DATABASE_URL;
  throw new Error('DATABASE_URL is not set (copy .env.example to .env or export it)');
}

/** Redacts the password for log output. */
export function describeDatabaseUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    return u.toString();
  } catch {
    return '<unparseable DATABASE_URL>';
  }
}
