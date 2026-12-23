import { type Browser, type BrowserContext, type Page, expect, test } from '@playwright/test';

/**
 * Catalogue tenant isolation through the real browser (M2 design §7.1, §8.4): a second merchant
 * account cannot see or reach the first merchant's product **by any route the browser can take** —
 * the dashboard list, a direct `/dashboard/<storeA>/products/<productId>` URL, and the `/api/*`
 * bridge the same browser could call by hand.
 *
 * Two properties are asserted, not one:
 *
 * 1. **404-shaped, never 403.** A store or product the caller cannot see answers exactly as a
 *    missing one does, so membership is not probeable. `403 FORBIDDEN` is reserved for a caller who
 *    CAN see the row but lacks the manager role, and must never appear here.
 * 2. **No partial render.** The 404 page must not contain the store name or the product title.
 *    A page that renders a heading before discovering the 404 would leak exactly what the status
 *    code hides.
 *
 * Needs Postgres (the API runs in-process behind `/api` and the server actions). No storage driver
 * is needed: the product stays a draft with no files, because tenancy does not depend on publishing
 * and a second upload would cost the gate spec's rate-limit budget.
 *
 * Rate limit: `POST /v1/auth/register` allows 10/min/IP. This spec registers 2 accounts;
 * `e2e/m2-catalogue.spec.ts` registers 1 and `e2e/m1-tenancy.spec.ts` 2 plus 2 logins. With CI's
 * `workers: 1` they are sequential, but a retried run can crowd one minute — recount before adding
 * an account step here.
 *
 * The same isolation is asserted server-side, against a real Postgres, in
 * `apps/api/src/products.integration.test.ts` (a second merchant gets 404 on the first's product)
 * and in `packages/db`'s integration suite (a cross-tenant read returns zero rows). The Playwright
 * job stays `continue-on-error: true` until M6, so this spec is the demonstration and those are the
 * enforcement.
 */

const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
const PASSWORD = `m2-tenancy-${suffix}-pw!`;

const merchantA = { email: `m2-ta-${suffix}@example.com`, org: `Org TA ${suffix}` };
const merchantB = { email: `m2-tb-${suffix}@example.com`, org: `Org TB ${suffix}` };
const storeA = { name: `Alpha Catalogue ${suffix}`, slug: `m2ta-${suffix}` };
const storeB = { name: `Beta Catalogue ${suffix}`, slug: `m2tb-${suffix}` };
const productA = { title: `Secret Atlas ${suffix}`, slug: `secret-${suffix}`, price: '7.00' };

async function register(page: Page, merchant: { email: string; org: string }) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(merchant.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Organisation name').fill(merchant.org);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('merchant-email')).toHaveText(merchant.email);
}

/** Create a store through the UI and return its id from the settings URL it lands on. */
async function createStore(page: Page, store: { name: string; slug: string }): Promise<string> {
  await page.goto('/dashboard/stores/new');
  await page.getByLabel('Store name').fill(store.name);
  await page.getByLabel('Slug').fill(store.slug);
  await page.getByLabel('Currency').selectOption('USD');
  await page.getByRole('button', { name: 'Create store' }).click();
  // 60s: the dev server compiles the settings route on the first visit (cold compile cache).
  await expect(page).toHaveURL(/\/dashboard\/[0-9a-f-]{36}\/settings\?created=1$/, {
    timeout: 60_000,
  });
  const storeId = /\/dashboard\/([0-9a-f-]{36})\/settings/.exec(page.url())?.[1];
  expect(storeId).toBeDefined();
  return storeId as string;
}

async function newMerchantContext(
  browser: Browser,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  return { context, page };
}

/** Body of an API reply as text, for "the title is nowhere in here" assertions. */
async function errorCodeOf(body: string): Promise<string | undefined> {
  try {
    const parsed: unknown = JSON.parse(body);
    const error = (parsed as { error?: { code?: unknown } }).error;
    return typeof error?.code === 'string' ? error.code : undefined;
  } catch {
    return undefined;
  }
}

test.describe('M2 catalogue tenancy (a second merchant reaches nothing)', () => {
  test.describe.configure({ timeout: 180_000 });

  test('merchant B cannot see or reach merchant A’s product by any route', async ({ browser }) => {
    const a = await newMerchantContext(browser);
    const b = await newMerchantContext(browser);

    try {
      let storeAId = '';
      let productAId = '';
      let productAUrl = '';

      await test.step('(a) merchant A creates a store and a draft product', async () => {
        await register(a.page, merchantA);
        storeAId = await createStore(a.page, storeA);

        await a.page.goto(`/dashboard/${storeAId}/products/new`);
        await a.page.getByLabel('Product title').fill(productA.title);
        await a.page.getByLabel('Slug').fill(productA.slug);
        await a.page.getByLabel('Price').fill(productA.price);
        await a.page.getByRole('button', { name: 'Create product' }).click();
        await expect(a.page).toHaveURL(
          /\/dashboard\/[0-9a-f-]{36}\/products\/[0-9a-f-]{36}\?created=1$/,
        );

        const matched = /\/products\/([0-9a-f-]{36})\?/.exec(a.page.url());
        productAId = matched?.[1] ?? '';
        expect(productAId).toMatch(/^[0-9a-f-]{36}$/);
        productAUrl = `/dashboard/${storeAId}/products/${productAId}`;

        await a.page.goto(`/dashboard/${storeAId}/products`);
        await expect(a.page.getByTestId('product-row')).toHaveCount(1);
        await expect(a.page.getByTestId('product-row')).toContainText(productA.title);
      });

      await test.step('(b) merchant B’s own catalogue is empty', async () => {
        await register(b.page, merchantB);
        const storeBId = await createStore(b.page, storeB);

        await b.page.goto(`/dashboard/${storeBId}/products`);
        await expect(b.page.getByTestId('product-list-empty')).toBeVisible();
        await expect(b.page.getByTestId('product-row')).toHaveCount(0);
        await expect(b.page.getByText(productA.title)).toHaveCount(0);
      });

      await test.step('(c) B gets a byte-identical 404 on A’s catalogue pages', async () => {
        const list = await b.page.goto(`/dashboard/${storeAId}/products`);
        expect(list?.status(), 'another tenant’s product list is 404, never 403').toBe(404);
        await expect(
          b.page.getByRole('heading', { level: 1, name: 'Page not found' }),
        ).toBeVisible();
        await expect(b.page.getByText(storeA.name)).toHaveCount(0);
        await expect(b.page.getByText(productA.title)).toHaveCount(0);

        const detail = await b.page.goto(productAUrl);
        expect(detail?.status(), 'another tenant’s product page is 404, never 403').toBe(404);
        await expect(
          b.page.getByRole('heading', { level: 1, name: 'Page not found' }),
        ).toBeVisible();
        // No partial render: not the title, not the slug, not the price, nowhere in the document.
        const html = await b.page.content();
        expect(html).not.toContain(productA.title);
        expect(html).not.toContain(productA.slug);
        expect(html).not.toContain(storeA.name);
        await expect(b.page.locator('[data-slot="product-settings"]')).toHaveCount(0);
        await expect(b.page.getByTestId('asset-panel')).toHaveCount(0);
      });

      await test.step('(d) B gets 404 NOT_FOUND from the /api bridge the browser can call', async () => {
        const origin = new URL(b.page.url()).origin;
        const paths = [
          `/api/v1/stores/${storeAId}/products`,
          `/api/v1/stores/${storeAId}/products/${productAId}`,
          `/api/v1/stores/${storeAId}/products/${productAId}/assets`,
        ];

        for (const path of paths) {
          const response = await b.context.request.get(path);
          expect(response.status(), `${path} must answer 404`).toBe(404);
          const body = await response.text();
          expect(await errorCodeOf(body), `${path} must answer NOT_FOUND`).toBe('NOT_FOUND');
          expect(body).not.toContain(productA.title);
          expect(body).not.toContain(productA.slug);
          expect(body).not.toContain(storeA.name);
        }

        // A write is refused the same way. `origin` is sent because the CSRF guard would otherwise
        // answer 403 for a reason that has nothing to do with tenancy, which would hide the result.
        const patch = await b.context.request.patch(
          `/api/v1/stores/${storeAId}/products/${productAId}`,
          {
            headers: { origin, 'content-type': 'application/json' },
            data: { title: 'Taken over' },
          },
        );
        expect(patch.status(), 'a cross-tenant write is 404, never 403').toBe(404);
        expect(await errorCodeOf(await patch.text())).toBe('NOT_FOUND');

        // Asset routes too: the object key lives on a row B must not be able to address at all.
        const intent = await b.context.request.post(
          `/api/v1/stores/${storeAId}/products/${productAId}/assets/upload-intent`,
          {
            headers: { origin, 'content-type': 'application/json' },
            data: { fileName: 'take.pdf', contentType: 'application/pdf', sizeBytes: 607 },
          },
        );
        expect(intent.status(), 'a cross-tenant upload intent is 404, never 403').toBe(404);
        expect(await errorCodeOf(await intent.text())).toBe('NOT_FOUND');
      });

      await test.step('(e) A still owns the product (nothing above changed it)', async () => {
        // Through A's own session, as one request rather than a page render: the merchant pages
        // issue four API calls each and the global limit is 120 req/min/IP for the whole run.
        const mine = await a.context.request.get(
          `/api/v1/stores/${storeAId}/products/${productAId}`,
        );
        expect(mine.status()).toBe(200);
        const body: unknown = await mine.json();
        expect(body).toMatchObject({ title: productA.title, status: 'draft' });
      });

      await test.step('(f) with no session at all the page redirects and the API answers 401', async () => {
        const anonymous = await browser.newContext();
        try {
          const anonymousPage = await anonymous.newPage();
          await anonymousPage.goto(productAUrl);
          // The layout and the page both call `requireUser`, so `?next=` is either `/dashboard` or
          // the full product path depending on which redirect wins the race; both are safe.
          await expect(anonymousPage).toHaveURL(/\/login\?next=%2Fdashboard/);
          await expect(
            anonymousPage.getByRole('heading', { level: 1, name: 'Sign in' }),
          ).toBeVisible();

          const response = await anonymous.request.get(
            `/api/v1/stores/${storeAId}/products/${productAId}`,
          );
          // 401 for "no session", 404 for "not yours": the two are different answers on purpose,
          // and neither is 403.
          expect(response.status()).toBe(401);
          expect(await errorCodeOf(await response.text())).toBe('UNAUTHENTICATED');
        } finally {
          await anonymous.close();
        }
      });
    } finally {
      await a.context.close();
      await b.context.close();
    }
  });
});
