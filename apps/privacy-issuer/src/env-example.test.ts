import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { serverEnvSchema } from '@veilcommerce/config';
import { describe, expect, it } from 'vitest';

import { issuerEnvSchema } from './env.js';

/**
 * Companion to packages/config/src/env-example.test.ts: that test allowlists the issuer-only keys
 * by name, so this one pins the issuer schema's extras to exactly that pair and proves the root
 * `.env.example` documents them. Adding a key to `issuerEnvSchema` fails here (and the config-side
 * test fails on the unknown documented key) until both the template and the allowlist move.
 */

const ENV_EXAMPLE_PATH = fileURLToPath(new URL('../../../.env.example', import.meta.url));

const KEY_LINE = /^#? ?([A-Z][A-Z0-9_]*)=/;

function documentedKeys(): Set<string> {
  const keys = new Set<string>();
  for (const line of readFileSync(ENV_EXAMPLE_PATH, 'utf8').split('\n')) {
    const match = KEY_LINE.exec(line);
    if (match?.[1] !== undefined) keys.add(match[1]);
  }
  return keys;
}

describe('issuer-only env keys stay documented in .env.example', () => {
  const serverKeys = new Set(Object.keys(serverEnvSchema.shape));
  const issuerOnly = Object.keys(issuerEnvSchema.shape)
    .filter((key) => !serverKeys.has(key))
    .sort();

  it('the issuer schema adds exactly the two chain-mode keys on top of the server schema', () => {
    expect(issuerOnly).toEqual(['MIDNIGHT_PRIVATE_STATE_PASSWORD', 'MIDNIGHT_WALLET_SEED_REF']);
  });

  it('.env.example documents every issuer-only key', () => {
    const documented = documentedKeys();
    const missing = issuerOnly.filter((key) => !documented.has(key));
    expect(missing, 'issuer-only keys missing from .env.example').toEqual([]);
  });
});
