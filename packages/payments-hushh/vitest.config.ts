import { defineConfig } from 'vitest/config';

// Default run: compact-runtime SIMULATION tests on our own Compact 0.36.1 build of the Hushh contracts
// (no Docker, no proofs, no network). `pnpm test` compiles first (scripts/compile.mjs --skip-zk).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/managed/**', 'vendor/**'],
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // The compiler emits a source map pointing at stdlib sources it does not ship; silence Vite's warning.
    onConsoleLog(log) {
      return log.includes('Sourcemap for') && log.includes('missing source files')
        ? false
        : undefined;
    },
  },
});
