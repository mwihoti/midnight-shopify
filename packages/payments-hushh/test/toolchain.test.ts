// Guards the toolchain isolation this package exists for: the compiled Hushh modules must be a
// Compact 0.36.1 / compact-runtime 0.21.0 build, and the runtime we load them with must be 0.21.0.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { versionString } from '@midnight-ntwrk/compact-runtime';
import { describe, expect, it } from 'vitest';

import { HUSHH_NETWORKS, HUSHH_NETWORK_IDS, HUSHH_TOOLCHAIN } from '../src/index.js';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const managed = join(pkgRoot, 'src', 'managed');
const require = createRequire(import.meta.url);

describe('Hushh toolchain isolation', () => {
  it.each(['hushh_vault', 'night_registry'])(
    '%s compiled module checks compact-runtime 0.21.0',
    (contract) => {
      const source = readFileSync(join(managed, contract, 'contract', 'index.js'), 'utf8');
      expect(source).toContain(`checkRuntimeVersion('${HUSHH_TOOLCHAIN.compactRuntime}')`);
      expect(HUSHH_TOOLCHAIN.compactRuntime).toBe('0.21.0');
    },
  );

  it('the installed @midnight-ntwrk/compact-runtime is exactly 0.21.0 (not the 0.22.0 used elsewhere)', () => {
    expect(versionString).toBe(HUSHH_TOOLCHAIN.compactRuntime);
    const manifest = require('@midnight-ntwrk/compact-runtime/package.json') as { version: string };
    expect(manifest.version).toBe('0.21.0');
  });

  it.each(['hushh_vault', 'night_registry'])(
    '%s/BUILD.json records the source hash and toolchain the output on disk was built from',
    (contract) => {
      const manifest = JSON.parse(
        readFileSync(join(managed, contract, 'BUILD.json'), 'utf8'),
      ) as Record<string, unknown>;
      const source = readFileSync(join(pkgRoot, 'contracts', `${contract}.compact`));
      expect(manifest).toMatchObject({
        contract,
        source: `contracts/${contract}.compact`,
        sourceSha256: createHash('sha256').update(source).digest('hex'),
        toolchain: HUSHH_TOOLCHAIN.compact,
        runtime: HUSHH_TOOLCHAIN.compactRuntime,
      });
      // `keys` tells the truth about keys/ on disk (a --skip-zk pass keeps a fresh keyed build).
      expect(manifest['keys']).toBe(existsSync(join(managed, contract, 'keys')));
    },
  );

  it('src/managed/TOOLCHAIN.txt records the pinned compiler', () => {
    const report = readFileSync(join(managed, 'TOOLCHAIN.txt'), 'utf8');
    expect(report).toMatch(/^release:\s+0\.36\.1$/m);
    expect(report).toMatch(/^language-version:\s+0\.28\.0$/m);
    expect(report).toMatch(/^runtime-version:\s+0\.21\.0$/m);
    expect(HUSHH_TOOLCHAIN).toMatchObject({ compact: '0.36.1', language: '0.28.0' });
  });

  it('declared Midnight.js / ledger pins match the tuple Hushh was built with', () => {
    const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies['@midnight-ntwrk/compact-runtime']).toBe(
      HUSHH_TOOLCHAIN.compactRuntime,
    );
    expect(pkg.dependencies['@midnightntwrk/midnight-js-contracts']).toBe(
      HUSHH_TOOLCHAIN.midnightJs,
    );
    expect(pkg.dependencies['@midnightntwrk/midnight-js-types']).toBe(HUSHH_TOOLCHAIN.midnightJs);
    expect(pkg.dependencies['@midnightntwrk/ledger-v9']).toBe(HUSHH_TOOLCHAIN.ledger);
  });

  it('vendored deployments cover exactly the networks we allow (no preview, no mainnet)', () => {
    expect(Object.keys(HUSHH_NETWORKS).sort()).toEqual([...HUSHH_NETWORK_IDS].sort());
    for (const id of HUSHH_NETWORK_IDS) expect(id).not.toContain('mainnet');
    expect(HUSHH_NETWORKS.preprod.vault).toBe(
      'c6c3efd0d1a593cf38b2930f486c7c27accef8062e978a2deceb99cc27a19980',
    );
    expect(HUSHH_NETWORKS.preprod.registry).toBe(
      'e9a499d3952b55d1e2b7bf19fc601553da749d585be740128030aa0ec9c21563',
    );
  });
});
