#!/usr/bin/env node
// Copies the compiled Hushh vault zk assets to a directory a web server can publish:
//
//   node scripts/zk-export.mjs <destDir>      -> <destDir>/hushh_vault/{keys,zkir,compiler}
//
// FetchZkConfigProvider (midnight-js 5) fetches `<base>/hushh_vault/keys/deposit.prover`, `zkir/deposit.bzkir`
// and `compiler/contract-manifest.json` from the page origin; the deposit circuit's prover key is what the
// wallet's proving provider (or a local proof server) needs. Keys come from `compile:zk` (Compact 0.36.1,
// full compile); when they are missing this script runs scripts/compile.mjs first.
//
// Without the `compact` CLI on PATH (developer machine without the toolchain) nothing can be exported: the
// script prints a loud notice and exits 0 so `next build` still works, unless CI=true or
// VEIL_REQUIRE_COMPACT=1 (then exit 2, same policy as compile.mjs --optional).
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTRACT = 'hushh_vault';
const PARTS = ['keys', 'zkir', 'compiler'];
const CIRCUITS = ['deposit', 'claim'];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const managed = join(root, 'src', 'managed', CONTRACT);

const dest = process.argv[2];
if (!dest) {
  console.error('usage: node scripts/zk-export.mjs <destDir>');
  process.exit(2);
}

function isTruthy(value) {
  return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
}
const required = isTruthy(process.env.CI) || isTruthy(process.env.VEIL_REQUIRE_COMPACT);

function keysPresent() {
  return CIRCUITS.every((c) =>
    ['prover', 'verifier'].every((k) => existsSync(join(managed, 'keys', `${c}.${k}`))),
  );
}

if (!keysPresent()) {
  console.log(
    'zk-export: prover keys missing; running scripts/compile.mjs (full compile, with keys)',
  );
  const r = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'compile.mjs'), ...(required ? [] : ['--optional'])],
    { stdio: 'inherit', cwd: root },
  );
  if (r.status !== 0) process.exit(r.status ?? 1);
}

if (!keysPresent()) {
  const msg =
    `zk-export: ${CONTRACT} prover keys are still missing (Compact toolchain not installed?). ` +
    'Nothing exported; the "Pay with Hushh" island cannot prove deposits until `pnpm --filter ' +
    '@veilcommerce/payments-hushh compile:zk` succeeds.';
  if (required) {
    console.error(msg);
    process.exit(2);
  }
  process.stderr.write(`\n${'='.repeat(80)}\n ${msg}\n${'='.repeat(80)}\n\n`);
  process.exit(0);
}

const target = join(resolve(dest), CONTRACT);
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
let bytes = 0;
for (const part of PARTS) {
  const from = join(managed, part);
  if (!existsSync(from)) {
    console.error(`zk-export: ${from} is missing`);
    process.exit(2);
  }
  cpSync(from, join(target, part), { recursive: true });
  for (const f of readdirSync(join(target, part))) bytes += statSync(join(target, part, f)).size;
}
console.log(
  `zk-export: ${CONTRACT} {${PARTS.join(',')}} -> ${target} (${(bytes / 1024).toFixed(0)} KiB)`,
);
