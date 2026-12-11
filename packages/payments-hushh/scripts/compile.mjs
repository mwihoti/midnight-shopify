#!/usr/bin/env node
// Compiles the vendored Hushh Compact contracts with the toolchain Hushh itself was built with.
//
//   node scripts/compile.mjs --skip-zk        fast path: TS bindings + ZKIR, no proving keys (CI, Vitest).
//                                             A FRESH keyed build (same source, same toolchain, keys/
//                                             present) is a superset of this output and is KEPT, never
//                                             overwritten, so `compile:zk` followed by `test` leaves the
//                                             prover keys the e2e and the island need in place.
//   node scripts/compile.mjs                  full path: also writes keys/<circuit>.prover|verifier
//                                             (vault ~0.9 MB; registry link_* keys ~4.2 MB each)
//   node scripts/compile.mjs --if-missing     only compile contracts whose output is absent or STALE
//                                             (source or toolchain changed since the recorded build)
//   node scripts/compile.mjs --optional       when the `compact` CLI is NOT installed, print a loud
//                                             SKIPPED notice and exit 0 instead of failing, so the
//                                             root `pnpm typecheck|test|build` stay green on machines
//                                             without the Compact toolchain. Ignored (hard failure)
//                                             when CI=true or VEIL_REQUIRE_COMPACT=1.
//   node scripts/compile.mjs <flags> -- <cmd> run <cmd> (e.g. `vitest run`) after a successful
//                                             compile; with --optional the command is skipped too
//                                             when the CLI is absent (nothing to test or type-check).
//
// Toolchain isolation: the Hushh contracts deployed on Midnight preprod were compiled with Compact
// toolchain 0.36.1 (language 0.28.0, compact-runtime 0.21.0). The rest of this repository uses
// 0.37.0 / runtime 0.22.0 (contracts/purchase-entitlement). The two tuples are not interchangeable
// (compiled modules call `checkRuntimeVersion`), so this script never touches the default toolchain:
// it installs 0.36.1 side by side with `compact update --no-set-default 0.36.1` and selects it per
// invocation with `compact compile +0.36.1 ...`.
//
// Output goes to src/managed/<contract>/ (gitignored) plus src/managed/<contract>/BUILD.json (source
// SHA-256, toolchain, whether keys were generated: the freshness record the rules above are decided on)
// and src/managed/TOOLCHAIN.txt with the exact `compact compile +0.36.1 --version --verbose` report.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Keep in sync with src/index.ts HUSHH_TOOLCHAIN and vendor/hushh-sdk/NOTICE.md.
const HUSHH_TOOLCHAIN = '0.36.1';
const HUSHH_RUNTIME = '0.21.0';
// Pinned devtools CLI release used for the installer (same as contracts/purchase-entitlement, ADR-0008).
const CLI_RELEASE_TAG = 'compact-v0.5.3';
const INSTALLER_URL = `https://github.com/midnightntwrk/compact/releases/download/${CLI_RELEASE_TAG}/compact-installer.sh`;

const argv = process.argv.slice(2);
const separator = argv.indexOf('--');
const flags = new Set(separator === -1 ? argv : argv.slice(0, separator));
const followUp = separator === -1 ? [] : argv.slice(separator + 1);
const skipZk = flags.has('--skip-zk');
const ifMissing = flags.has('--if-missing');
const optional = flags.has('--optional');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const contractsDir = join(root, 'contracts');
const outRoot = join(root, 'src', 'managed');

function isTruthy(value) {
  return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
}

/** A missing compiler is only tolerable on a developer machine, never in CI. */
const compilerRequired =
  !optional || isTruthy(process.env.CI) || isTruthy(process.env.VEIL_REQUIRE_COMPACT);

const installHint =
  `  curl --proto '=https' --tlsv1.2 -LsSf ${INSTALLER_URL} | sh\n` +
  `  compact update --no-set-default ${HUSHH_TOOLCHAIN}\n` +
  '  (see README "Toolchain"; CI verifies the installer SHA-256 before running it)';

function skipOrFail(cmd) {
  if (!compilerRequired) {
    process.stderr.write(
      '\n' +
        '================================================================================\n' +
        ` packages/payments-hushh: SKIPPED - the "${cmd}" CLI is not on PATH.\n` +
        ' Hushh contract compile, type-check and simulation tests did NOT run in this package.\n' +
        ' Install the Compact developer tools to run them locally:\n' +
        `${installHint}\n` +
        ' Set VEIL_REQUIRE_COMPACT=1 (CI sets CI=true) to turn this skip into a failure.\n' +
        '================================================================================\n\n',
    );
    process.exit(0);
  }
  console.error(
    `compile: "${cmd}" not found${isTruthy(process.env.CI) ? ' (CI=true, so this is a failure)' : ''}. ` +
      'Install the Compact developer tools:\n' +
      installHint,
  );
  process.exit(2);
}

function run(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, { encoding: 'utf8', ...opts });
  if (r.error) {
    if (r.error.code === 'ENOENT') skipOrFail(cmd);
    throw r.error;
  }
  return r;
}

const versionArgs = ['compile', `+${HUSHH_TOOLCHAIN}`, '--version', '--verbose'];

/** `compact compile +0.36.1 --version --verbose`, installing the toolchain side by side if absent. */
function probeToolchain() {
  let probe = run('compact', versionArgs);
  if (probe.status !== 0) {
    console.log(
      `compile: Compact toolchain ${HUSHH_TOOLCHAIN} is not installed; running ` +
        `\`compact update --no-set-default ${HUSHH_TOOLCHAIN}\` (the default toolchain is left unchanged)`,
    );
    const upd = run('compact', ['update', '--no-set-default', HUSHH_TOOLCHAIN], {
      stdio: 'inherit',
    });
    if (upd.status !== 0) {
      console.error(`compile: compact update failed (exit ${upd.status})`);
      process.exit(upd.status ?? 1);
    }
    probe = run('compact', versionArgs);
    if (probe.status !== 0) {
      process.stderr.write(probe.stdout + probe.stderr);
      console.error(`compile: toolchain ${HUSHH_TOOLCHAIN} still unavailable after update`);
      process.exit(2);
    }
  }
  const report = (probe.stdout + probe.stderr).trim();
  const field = (name) => report.match(new RegExp(`^${name}:\\s*(.+)$`, 'm'))?.[1]?.trim() ?? '';
  const release = field('release');
  const runtime = field('runtime-version');
  if (release !== HUSHH_TOOLCHAIN || runtime !== HUSHH_RUNTIME) {
    console.error(
      `compile: expected toolchain ${HUSHH_TOOLCHAIN} / runtime ${HUSHH_RUNTIME} but the compiler reported:\n${report}`,
    );
    process.exit(2);
  }
  return report;
}

const report = probeToolchain();

const sources = readdirSync(contractsDir)
  .filter((f) => f.endsWith('.compact'))
  .sort();
if (sources.length === 0) {
  console.error('compile: no .compact sources in contracts/');
  process.exit(2);
}

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** `keys/` exists and holds at least one prover key (a half-written dir counts as "no keys"). */
function hasKeys(outDir) {
  const dir = join(outDir, 'keys');
  return existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.prover'));
}

/** BUILD.json written by the last successful compile of this contract, or null. */
function readManifest(outDir) {
  const path = join(outDir, 'BUILD.json');
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** True when the recorded build matches today's source and toolchain and its module is on disk. */
function isFresh(outDir, manifest, sourceHash) {
  return (
    manifest !== null &&
    manifest.sourceSha256 === sourceHash &&
    manifest.toolchain === HUSHH_TOOLCHAIN &&
    manifest.runtime === HUSHH_RUNTIME &&
    existsSync(join(outDir, 'contract', 'index.js')) &&
    existsSync(join(outDir, 'zkir'))
  );
}

let compiled = 0;
const modes = [];
for (const file of sources) {
  const name = file.replace(/\.compact$/, '');
  const outDir = join(outRoot, name);
  const source = join(contractsDir, file);
  const sourceHash = sha256(source);
  const fresh = isFresh(outDir, readManifest(outDir), sourceHash);
  const keyed = fresh && hasKeys(outDir);

  // Decide whether to compile. A fresh keyed build satisfies every request except an explicit full
  // recompile (`compile:zk` without --if-missing); a fresh key-less build satisfies --if-missing
  // requests that do not need keys.
  let skip = false;
  if (keyed) skip = skipZk || ifMissing;
  else if (fresh && skipZk && ifMissing) skip = true;
  if (skip) {
    modes.push(`${name}: ${keyed ? 'with keys' : 'skip-zk'} (kept)`);
    console.log(
      `compile: src/managed/${name} is up to date (${keyed ? 'with keys' : 'skip-zk'}, source ${sourceHash.slice(0, 12)}…); kept`,
    );
    continue;
  }
  const discardingKeys = skipZk && !fresh && hasKeys(outDir);

  // The manifest is only ever written after a successful compile; drop the old one first so a failed or
  // interrupted compile can never leave a record that claims the half-written output is fresh.
  rmSync(join(outDir, 'BUILD.json'), { force: true });
  const cmdArgs = ['compile', `+${HUSHH_TOOLCHAIN}`];
  if (skipZk) cmdArgs.push('--skip-zk');
  cmdArgs.push(source, outDir);
  const started = Date.now();
  const r = run('compact', cmdArgs);
  const ms = Date.now() - started;
  if (r.status !== 0) {
    process.stderr.write(r.stdout);
    process.stderr.write(r.stderr);
    console.error(`compile: ${file} failed (exit ${r.status})`);
    process.exit(r.status ?? 1);
  }
  const out = (r.stdout + r.stderr).trim();
  if (out) process.stdout.write(out + '\n');
  const withKeys = hasKeys(outDir);
  writeFileSync(
    join(outDir, 'BUILD.json'),
    JSON.stringify(
      {
        contract: name,
        source: `contracts/${file}`,
        sourceSha256: sourceHash,
        toolchain: HUSHH_TOOLCHAIN,
        runtime: HUSHH_RUNTIME,
        keys: withKeys,
        compiledAt: new Date().toISOString(),
      },
      null,
      2,
    ) + '\n',
  );
  modes.push(`${name}: ${withKeys ? 'with keys' : 'skip-zk'}`);
  console.log(
    `compile: ${file} -> src/managed/${name} (${withKeys ? 'with keys' : 'skip-zk'}, ${ms} ms, toolchain ${HUSHH_TOOLCHAIN})`,
  );
  if (discardingKeys) {
    console.log(
      `compile: NOTE the previous prover keys of ${name} were stale (source or toolchain changed) and are gone; ` +
        'run `pnpm --filter @veilcommerce/payments-hushh compile:zk` before e2e:local or build:island',
    );
  }
  compiled += 1;
}
if (compiled === 0) console.log('compile: all outputs up to date, nothing to do');

// Record the exact compiler that produced src/managed/** (asserted by test/toolchain.test.ts) and, per
// contract, whether the build on disk carries prover keys.
mkdirSync(outRoot, { recursive: true });
writeFileSync(
  join(outRoot, 'TOOLCHAIN.txt'),
  `# Generated by scripts/compile.mjs: \`compact compile +${HUSHH_TOOLCHAIN} --version --verbose\`\n` +
    `# contracts: ${sources.join(', ')}\n` +
    modes.map((m) => `# ${m}\n`).join('') +
    report +
    '\n',
);

if (followUp.length > 0) {
  const [cmd, ...cmdArgs] = followUp;
  // Resolve through pnpm's node_modules/.bin so `vitest` / `tsc` work without a global install.
  const r = spawnSync(cmd, cmdArgs, {
    stdio: 'inherit',
    cwd: root,
    shell: process.platform === 'win32',
  });
  if (r.error) {
    console.error(`compile: could not run "${followUp.join(' ')}": ${r.error.message}`);
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}
