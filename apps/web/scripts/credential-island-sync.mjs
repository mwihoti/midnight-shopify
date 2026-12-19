#!/usr/bin/env node
// Builds the buyer "privacy credential" island and publishes it under apps/web/public/credentials/ (gitignored).
// Runs before `next dev` / `next build` (`predev` / `prebuild`) and on demand with
// `pnpm --filter @veilcommerce/web credentials:sync`.
//
//   public/credentials/credential-panel.js (+ assets/*.wasm)  <- packages/midnight-credentials/dist/island
//   public/credentials/zk/purchase-entitlement/{compiler,zkir,keys} <- contracts/purchase-entitlement/src/managed/purchase-entitlement
//
// The island is loaded at runtime from /credentials/credential-panel.js (components/CredentialPanel.tsx), so
// Next.js / Turbopack never bundles the Midnight WASM. Without the Compact compiler the island cannot be built;
// then this script warns and leaves public/credentials absent, and the panel reports itself unavailable.
// CI=true (outside Vercel) makes a missing island a hard failure. Vercel has no Compact compiler, so it warns.
//
// Skip entirely with CREDENTIALS_SYNC=skip.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(webRoot, '..', '..');
const islandPkgRoot = join(repoRoot, 'packages', 'midnight-credentials');
const islandDist = join(islandPkgRoot, 'dist', 'island');
const contractManaged = join(
  repoRoot,
  'contracts',
  'purchase-entitlement',
  'src',
  'managed',
  'purchase-entitlement',
);
const publicCredentials = join(webRoot, 'public', 'credentials');
const zkDest = join(publicCredentials, 'zk', 'purchase-entitlement');
const ISLAND_PKG = '@veilcommerce/midnight-credentials';

function isTruthy(value) {
  return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
}
const onVercel = process.env.VERCEL === '1';
const required = isTruthy(process.env.CI) && !onVercel;

if (process.env.CREDENTIALS_SYNC === 'skip') {
  console.log('credential-island-sync: skipped (CREDENTIALS_SYNC=skip)');
  process.exit(0);
}

function pnpm(args) {
  const r = spawnSync('pnpm', args, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (r.error) throw r.error;
  return r.status ?? 1;
}

function dirSize(dir) {
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    bytes += entry.isDirectory() ? dirSize(p) : statSync(p).size;
  }
  return bytes;
}

function warnOrFail(message) {
  if (required) {
    console.error(`credential-island-sync: ${message}`);
    process.exit(2);
  }
  process.stderr.write(
    `\n${'='.repeat(80)}\n credential-island-sync: ${message}\n${'='.repeat(80)}\n\n`,
  );
}

const built = pnpm(['--filter', ISLAND_PKG, 'run', 'build:island']);
if (built !== 0) {
  warnOrFail(`island build failed (exit ${built}); public/credentials not updated.`);
  process.exit(0);
}
if (!existsSync(join(islandDist, 'credential-panel.js'))) {
  warnOrFail('island bundle not produced; the credential panel will report itself as unavailable.');
  process.exit(0);
}

mkdirSync(publicCredentials, { recursive: true });
for (const entry of readdirSync(publicCredentials)) {
  if (entry !== 'zk') rmSync(join(publicCredentials, entry), { recursive: true, force: true });
}
cpSync(islandDist, publicCredentials, { recursive: true });
console.log(
  `credential-island-sync: island -> public/credentials (${(dirSize(islandDist) / 1024 / 1024).toFixed(1)} MiB incl. WASM)`,
);

if (!existsSync(join(contractManaged, 'keys'))) {
  warnOrFail(
    'purchase-entitlement proving keys missing (run compile:zk); proving will be unavailable.',
  );
  process.exit(0);
}
rmSync(zkDest, { recursive: true, force: true });
mkdirSync(zkDest, { recursive: true });
for (const dir of ['compiler', 'zkir', 'keys']) {
  cpSync(join(contractManaged, dir), join(zkDest, dir), { recursive: true });
}
console.log('credential-island-sync: zk assets -> public/credentials/zk/purchase-entitlement');
