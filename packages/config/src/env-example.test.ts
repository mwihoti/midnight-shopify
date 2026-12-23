import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { publicEnvSchema, serverEnvSchema } from './env.js';

/**
 * `.env.example` drift check (M5_REPORT §7 item 4, open since M3): the template at the repo root
 * must document every key the schemas validate, and must not invent keys nothing validates.
 * Runs as a normal unit test so `pnpm test` (and the CI `checks` job) enforces it.
 *
 * "Documented" means the key appears either as an active line (`KEY=value`) or as a commented
 * default (`# KEY=value`). Prose comments never match because a key only counts when the `=`
 * follows the name immediately at the start of the line.
 */

const ENV_EXAMPLE_PATH = fileURLToPath(new URL('../../../.env.example', import.meta.url));

const ACTIVE_KEY = /^([A-Z][A-Z0-9_]*)=/;
const COMMENTED_KEY = /^# ?([A-Z][A-Z0-9_]*)=/;

function parseEnvExample(): { active: Set<string>; commented: Set<string> } {
  const active = new Set<string>();
  const commented = new Set<string>();
  for (const line of readFileSync(ENV_EXAMPLE_PATH, 'utf8').split('\n')) {
    const activeMatch = ACTIVE_KEY.exec(line);
    if (activeMatch?.[1] !== undefined) {
      active.add(activeMatch[1]);
      continue;
    }
    const commentedMatch = COMMENTED_KEY.exec(line);
    if (commentedMatch?.[1] !== undefined) commented.add(commentedMatch[1]);
  }
  return { active, commented };
}

/**
 * Keys `.env.example` documents that `packages/config` deliberately does not validate.
 * Anything not listed here and not in a schema fails the test, so additions are explicit.
 */
const DOCUMENTED_NON_CONFIG_KEYS = new Set([
  // Validated by apps/privacy-issuer/src/env.ts (`issuerEnvSchema`), layered on loadServerEnv;
  // that package's env-example test keeps this pair in sync with the issuer schema.
  'MIDNIGHT_WALLET_SEED_REF',
  'MIDNIGHT_PRIVATE_STATE_PASSWORD',
  // Read by docker compose from the shell, never by any app (infra/docker-compose.yml).
  'COMPOSE_PROJECT_NAME',
  'POSTGRES_PORT',
  'REDIS_PORT',
]);

describe('.env.example stays in sync with the env schemas', () => {
  const schemaKeys = new Set([
    ...Object.keys(serverEnvSchema.shape),
    ...Object.keys(publicEnvSchema.shape),
  ]);
  const { active, commented } = parseEnvExample();
  const documented = new Set([...active, ...commented]);

  it('documents every schema key (active or as a commented default)', () => {
    const missing = [...schemaKeys].filter((key) => !documented.has(key)).sort();
    expect(missing, 'schema keys missing from .env.example').toEqual([]);
  });

  it('contains no key the schemas (or the explicit allowlist) do not know', () => {
    const unknown = [...documented]
      .filter((key) => !schemaKeys.has(key) && !DOCUMENTED_NON_CONFIG_KEYS.has(key))
      .sort();
    expect(unknown, 'unknown keys in .env.example (schema them or allowlist them)').toEqual([]);
  });

  it('keeps the allowlist minimal: nothing on it is also a schema key', () => {
    const redundant = [...DOCUMENTED_NON_CONFIG_KEYS].filter((key) => schemaKeys.has(key)).sort();
    expect(redundant).toEqual([]);
  });

  it('keeps the allowlist honest: everything on it is actually documented', () => {
    const stale = [...DOCUMENTED_NON_CONFIG_KEYS].filter((key) => !documented.has(key)).sort();
    expect(stale, 'allowlisted keys no longer in .env.example').toEqual([]);
  });
});
