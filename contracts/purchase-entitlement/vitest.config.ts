import { defineConfig } from 'vitest/config';

// Default run: compact-runtime SIMULATION tests only (no Docker, no proofs, < 1 s).
// Opt-in proof-server test: `pnpm run test:proof` (sets VEIL_RUN_PROOF_TESTS=1, needs `pnpm run proof:up`).
// Opt-in full local network tests (M0 gate, future): `*.local.test.ts`, never part of the default run.
const runProofTests = process.env['VEIL_RUN_PROOF_TESTS'] === '1';

export default defineConfig({
  test: {
    environment: 'node',
    include: runProofTests ? ['test/**/*.proof.test.ts'] : ['test/**/*.sim.test.ts'],
    exclude: ['**/node_modules/**', '**/managed/**'],
    // Proving is slow and memory-hungry: run proof tests one at a time.
    fileParallelism: !runProofTests,
    testTimeout: runProofTests ? 10 * 60_000 : 20_000,
    hookTimeout: runProofTests ? 10 * 60_000 : 20_000,
    // The compiler emits a source map pointing at stdlib sources it does not ship; silence Vite's warning.
    onConsoleLog(log) {
      return log.includes('Sourcemap for') && log.includes('missing source files')
        ? false
        : undefined;
    },
  },
});
