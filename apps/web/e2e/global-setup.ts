// Warms the dev server's on-demand compiles before any test runs. `next dev` compiles each route
// on its first visit — measured at ~28s for a heavy route on an idle machine — and whichever spec
// reaches a route first used to pay that inside a 5s `toHaveURL` budget, making the first-to-touch
// assert flaky on a cold compile cache. Fetching every route once here (dummy params are enough:
// a 404/redirect still compiles the route file) moves all of that out of the timed asserts.
// In CI the server is a production build with nothing to warm; the fetches are then just fast 200s/404s.
import type { FullConfig } from '@playwright/test';

const DUMMY_UUID = '00000000-0000-4000-8000-000000000000';

const WARM_ROUTES = [
  '/',
  '/pricing',
  '/register',
  '/login',
  '/admin',
  '/dashboard',
  '/dashboard/stores/new',
  `/dashboard/${DUMMY_UUID}/settings`,
  `/dashboard/${DUMMY_UUID}/products`,
  `/dashboard/${DUMMY_UUID}/products/new`,
  `/dashboard/${DUMMY_UUID}/products/${DUMMY_UUID}`,
  `/dashboard/${DUMMY_UUID}/orders`,
  `/dashboard/${DUMMY_UUID}/orders/${DUMMY_UUID}`,
  `/dashboard/${DUMMY_UUID}/payments`,
  '/s/warmup',
  '/s/warmup/cart',
  '/s/warmup/checkout',
  '/s/warmup/products/warmup',
  `/s/warmup/orders/${DUMMY_UUID}`,
  '/downloads/warmup',
  '/dev/credential-panel',
  '/dev/hushh-pay',
];

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) return;
  const started = Date.now();
  // Playwright launches the webServer before globalSetup, so the server answers already; each
  // fetch just has to outlive the route's compile. Modest concurrency keeps the compiler fed
  // without starving any single compile of CPU.
  const queue = [...WARM_ROUTES];
  const worker = async (): Promise<void> => {
    for (let route = queue.shift(); route !== undefined; route = queue.shift()) {
      try {
        await fetch(new URL(route, baseURL), { signal: AbortSignal.timeout(120_000) });
      } catch {
        // A refused or slow route falls back to the old behaviour: the first test to visit it waits.
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  // warn: the repo's lint config reserves console.log for application code.
  console.warn(
    `e2e warmup: ${WARM_ROUTES.length} routes in ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
}
