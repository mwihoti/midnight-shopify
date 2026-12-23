import { defineConfig, devices } from '@playwright/test';

const PORT = 3000;
const baseURL = process.env['PLAYWRIGHT_BASE_URL'] ?? `http://localhost:${PORT}`;
const isCI = Boolean(process.env['CI']);

export default defineConfig({
  testDir: './e2e',
  // Compiles every route once before the first test (see e2e/global-setup.ts): `next dev` builds
  // routes on demand and a first visit inside a 5s assert budget is a flake, not a regression.
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  workers: isCI ? 1 : undefined,
  reporter: isCI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // CI builds first (production server); locally reuse an already running `pnpm dev`.
    command: isCI ? 'pnpm build && pnpm start' : 'pnpm dev',
    url: baseURL,
    reuseExistingServer: !isCI,
    timeout: 180_000,
    env: {
      // The API runs in-process inside this server (ADR-0010) and no platform header carries the
      // visitor's address locally, so EVERY server-rendered call is keyed by the loopback peer and
      // the whole run shares ONE rate-limit bucket. At the production default of 120/min a suite
      // that renders a few dozen pages starts answering 429 — which a page turns into a 500, making
      // results depend on test order. Raised here, and here only; nothing is asserted about rate
      // limiting from the browser (`apps/api` covers the limiter directly).
      RATE_LIMIT_MAX: '1000000',
    },
  },
});
