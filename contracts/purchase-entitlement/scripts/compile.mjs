#!/usr/bin/env node
// Compiles every Compact source in src/ with the pinned toolchain.
//
//   node scripts/compile.mjs --skip-zk        fast path: TS bindings + ZKIR, no proving keys (CI, Vitest)
//   node scripts/compile.mjs                  full path: also writes keys/<circuit>.prover|verifier
//   node scripts/compile.mjs --if-missing     only compile sources whose output dir is absent
//   node scripts/compile.mjs --optional       when the `compact` CLI is NOT installed, print a loud
//                                             SKIPPED notice and exit 0 instead of failing, so the
//                                             root `pnpm typecheck|test|build` stay green on machines
//                                             without the Compact toolchain. Ignored (hard failure)
//                                             when CI=true or VEIL_REQUIRE_COMPACT=1, where a missing
//                                             compiler is a configuration bug, not a choice.
//   node scripts/compile.mjs <flags> -- <cmd> run <cmd> (e.g. `vitest run`) after a successful
//                                             compile; with --optional the command is skipped too
//                                             when the CLI is absent (nothing to test or type-check).
//
// Output goes to src/managed/<contract>/ (gitignored, regenerated on every compile).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Pinned Compact toolchain (docs.midnight.network support matrix, 2026-12-10). Keep in sync with
// packages/midnight/src/toolchain.ts, docs/spikes/midnight-research.md and .github/workflows/ci.yml.
const EXPECTED_TOOLCHAIN = '0.37.0';
// Pinned devtools CLI release used for the installer (ADR-0008: never `releases/latest`).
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
const srcDir = join(root, 'src');
const outRoot = join(srcDir, 'managed');

function isTruthy(value) {
  return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
}

/** A missing compiler is only tolerable on a developer machine, never in CI. */
const compilerRequired =
  !optional || isTruthy(process.env.CI) || isTruthy(process.env.VEIL_REQUIRE_COMPACT);

const installHint =
  `  curl --proto '=https' --tlsv1.2 -LsSf ${INSTALLER_URL} | sh\n` +
  `  compact update ${EXPECTED_TOOLCHAIN}\n` +
  '  (see README "Compact CLI"; CI verifies the installer SHA-256 before running it)';

function run(cmd, cmdArgs) {
  const r = spawnSync(cmd, cmdArgs, { encoding: 'utf8' });
  if (r.error) {
    if (r.error.code === 'ENOENT') {
      if (!compilerRequired) {
        process.stderr.write(
          '\n' +
            '================================================================================\n' +
            ` contracts/purchase-entitlement: SKIPPED - the "${cmd}" CLI is not on PATH.\n` +
            ' Compact compile, type-check and simulation tests did NOT run in this package.\n' +
            ' Install the pinned toolchain to run them locally:\n' +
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
    throw r.error;
  }
  return r;
}

const versionProbe = run('compact', ['compile', '--version']);
const toolchain = (versionProbe.stdout || '').trim().split(/\s+/)[0] ?? '';
if (toolchain !== EXPECTED_TOOLCHAIN) {
  console.error(
    `compile: expected Compact toolchain ${EXPECTED_TOOLCHAIN} but \`compact compile --version\` reported "${toolchain || versionProbe.stderr.trim()}".\n` +
      `  Run: compact update ${EXPECTED_TOOLCHAIN}`,
  );
  process.exit(2);
}

const sources = readdirSync(srcDir)
  .filter((f) => f.endsWith('.compact'))
  .sort();
if (sources.length === 0) {
  console.error('compile: no .compact sources in src/');
  process.exit(2);
}

let compiled = 0;
for (const file of sources) {
  const name = file.replace(/\.compact$/, '');
  const outDir = join(outRoot, name);
  const needsKeys = !skipZk && !existsSync(join(outDir, 'keys'));
  if (ifMissing && existsSync(join(outDir, 'contract', 'index.js')) && !needsKeys) {
    continue;
  }
  // A --skip-zk compile rewrites compiler/contract-manifest.json without the keys/ entries, and the
  // Midnight.js ZK provider then refuses the keys it finds on disk ("manifest does not certify this
  // artifact"). When keys already exist, compile them too so the manifest keeps certifying them.
  const keepKeys = skipZk && existsSync(join(outDir, 'keys'));
  const effectiveSkipZk = skipZk && !keepKeys;
  if (keepKeys) {
    console.log(
      `compile: ${name} has proving keys; compiling with keys so the manifest stays valid`,
    );
  }
  const cmdArgs = ['compile'];
  if (effectiveSkipZk) cmdArgs.push('--skip-zk');
  cmdArgs.push(join(srcDir, file), outDir);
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
  console.log(
    `compile: ${file} -> src/managed/${name} (${effectiveSkipZk ? 'skip-zk' : 'with keys'},${ms} ms, toolchain ${toolchain})`,
  );
  compiled += 1;
}
if (compiled === 0) console.log('compile: all outputs present, nothing to do');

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
