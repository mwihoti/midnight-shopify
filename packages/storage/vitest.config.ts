import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // The MinIO integration test (src/s3.integration.test.ts) talks to one shared endpoint and the
    // `fs` driver test writes into a temp directory, so files do not run in parallel.
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
