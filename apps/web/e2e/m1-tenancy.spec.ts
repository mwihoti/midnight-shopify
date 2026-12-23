import { type Browser, type BrowserContext, type Page, expect, test } from '@playwright/test';

/**
 * M1 tenancy flow through the real browser UI (M1 design §5.4): register merchant A, create and
 * publish a store, check the public storefront, keep a second store as a draft; register merchant B
 * in a separate browser context and confirm B sees none of A's stores (settings URL → 404, draft
 * storefront → 404, published storefront → 200); sign A out, sign in again (wrong password first),
 * and find both stores listed.
 *
 * Needs Postgres (the API runs in-process behind /api and the server actions). One serial test:
 * the steps share state, so a failure in the middle stops the flow with a meaningful step name.
 *
 * Rate limit: POST /v1/auth/register and /v1/auth/login allow 10 requests per minute per IP
 * (apps/api/src/routes/v1/auth.ts). This spec registers 2 users and logs in twice (one wrong
 * password, one right) per attempt; with the CI retry budget of 2 that is at most 6 registrations
 * and 6 logins in a minute. Do not add more account steps here without checking that budget.
 * Since M2 the budget is shared with `e2e/m2-catalogue.spec.ts` (1 registration) and
 * `e2e/m2-tenancy.spec.ts` (2), and since M6 with `e2e/m6-payment-accounts.spec.ts` (1), so a
 * full run spends 6 registrations and 2 logins.
 */

const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
const PASSWORD = `m1-tenancy-${suffix}-pw!`;

const merchantA = { email: `m1-a-${suffix}@example.com`, org: `Org A ${suffix}` };
const merchantB = { email: `m1-b-${suffix}@example.com`, org: `Org B ${suffix}` };
const alpha = { name: `Alpha ${suffix}`, slug: `alpha-${suffix}` };
const beta = { name: `Beta ${suffix}`, slug: `beta-${suffix}` };

const SETTINGS_URL = /\/dashboard\/[0-9a-f-]{36}\/settings(\?|$)/;

async function register(page: Page, merchant: { email: string; org: string }) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(merchant.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Organisation name').fill(merchant.org);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('merchant-email')).toHaveText(merchant.email);
}

async function createStore(page: Page, store: { name: string; slug: string }): Promise<string> {
  await page.goto('/dashboard/stores/new');
  await page.getByLabel('Store name').fill(store.name);
  // The slug follows the name until edited; typing the slug explicitly pins the expected value.
  await page.getByLabel('Slug').fill(store.slug);
  await page.getByLabel('Currency').selectOption('USD');
  await page.getByRole('button', { name: 'Create store' }).click();
  await expect(page).toHaveURL(SETTINGS_URL);
  await expect(page.getByRole('heading', { level: 1, name: store.name })).toBeVisible();
  await expect(page.getByTestId('banner-created')).toBeVisible();
  await expect(page.getByTestId('public-url')).toHaveText(new RegExp(`/s/${store.slug}$`));
  const url = new URL(page.url());
  return `${url.origin}${url.pathname}`;
}

async function expectStorefrontNotFound(page: Page, slug: string) {
  const response = await page.goto(`/s/${slug}`);
  expect(response?.status()).toBe(404);
  await expect(
    page.getByRole('heading', { level: 1, name: 'No published store at this address' }),
  ).toBeVisible();
}

async function expectStorefrontPublished(page: Page, store: { name: string; slug: string }) {
  const response = await page.goto(`/s/${store.slug}`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: store.name })).toBeVisible();
  // M2 replaced the "Catalogue arrives in M2" badge with the real catalogue. The stores in this
  // spec have no products, so the published storefront shows the empty catalogue and the cart
  // link; the product flow itself is e2e/m2-catalogue.spec.ts.
  await expect(page.getByRole('heading', { level: 2, name: 'Catalogue' })).toBeVisible();
  await expect(page.getByTestId('product-grid-empty')).toBeVisible();
  await expect(page.getByTestId('product-card')).toHaveCount(0);
  await expect(page.getByTestId('cart-link')).toHaveAttribute('href', `/s/${store.slug}/cart`);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    new RegExp(`^https?://[^/]+/s/${store.slug}$`),
  );
}

async function newMerchantContext(
  browser: Browser,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  return { context, page };
}

test.describe('M1 tenancy (register, store, publish, isolation, sign-out, sign-in)', () => {
  // One flow with many navigations against the production server; the default 30 s is too tight.
  test.describe.configure({ timeout: 180_000 });

  test('two merchants, two stores, one public address', async ({ browser }) => {
    const a = await newMerchantContext(browser);
    const b = await newMerchantContext(browser);
    let alphaSettingsUrl = '';

    try {
      await test.step('(a) merchant A registers, creates Alpha and publishes it', async () => {
        await register(a.page, merchantA);
        await expect(
          a.page.getByRole('heading', { level: 2, name: 'No stores yet' }),
        ).toBeVisible();
        await a.page.getByRole('link', { name: 'Create your first store' }).click();
        await expect(a.page).toHaveURL(/\/dashboard\/stores\/new$/);

        alphaSettingsUrl = await createStore(a.page, alpha);
        await expectStorefrontNotFound(a.page, alpha.slug);

        await a.page.goto(alphaSettingsUrl);
        await a.page.getByRole('button', { name: 'Publish', exact: true }).click();
        await expect(a.page).toHaveURL(/\/settings\?saved=1$/);
        await expect(a.page.getByTestId('banner-saved')).toBeVisible();
        await expect(a.page.locator('[data-slot="store-status-pill"]')).toHaveText('Published');
        await expect(a.page.getByRole('link', { name: 'View storefront' }).first()).toBeVisible();
        // `exact`: the published state offers "Unpublish", which a substring match would count.
        await expect(a.page.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);
        await expect(a.page.getByRole('button', { name: 'Unpublish' })).toBeVisible();

        await expectStorefrontPublished(a.page, alpha);
      });

      await test.step('(b) merchant A creates Beta and leaves it a draft', async () => {
        await createStore(a.page, beta);
        await expect(a.page.locator('[data-slot="store-status-pill"]')).toHaveText('Draft');
        await expectStorefrontNotFound(a.page, beta.slug);

        await a.page.goto('/dashboard');
        await expect(a.page.getByTestId('store-row')).toHaveCount(2);
      });

      await test.step('(c) merchant B (new browser context) sees none of A’s stores', async () => {
        await register(b.page, merchantB);
        await expect(
          b.page.getByRole('heading', { level: 2, name: 'No stores yet' }),
        ).toBeVisible();
        await expect(b.page.getByTestId('store-row')).toHaveCount(0);

        const settings = await b.page.goto(alphaSettingsUrl);
        expect(settings?.status()).toBe(404);
        await expect(
          b.page.getByRole('heading', { level: 1, name: 'Page not found' }),
        ).toBeVisible();
        await expect(b.page.getByText(alpha.name)).toHaveCount(0);

        await expectStorefrontNotFound(b.page, beta.slug);
        await expectStorefrontPublished(b.page, alpha);
      });

      await test.step('(d) merchant A signs out; /dashboard redirects to /login', async () => {
        await a.page.goto('/dashboard');
        await a.page.getByRole('button', { name: 'Sign out' }).click();
        await expect(a.page).toHaveURL(/\/$/);
        await a.page.goto('/dashboard');
        await expect(a.page).toHaveURL(/\/login\?next=%2Fdashboard$/);
        await expect(a.page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
      });

      await test.step('(f) a wrong password is rejected with the generic message', async () => {
        // Done before (e): the failed attempt leaves the sign-in form on screen for the retry.
        await a.page.getByLabel('Email').fill(merchantA.email);
        await a.page.getByLabel('Password', { exact: true }).fill(`${PASSWORD}-wrong`);
        await a.page.getByRole('button', { name: 'Sign in' }).click();
        await expect(a.page.getByTestId('form-error')).toContainText('Invalid email or password');
        await expect(a.page).toHaveURL(/\/login/);
      });

      await test.step('(e) merchant A signs in again and sees both stores', async () => {
        await a.page.getByLabel('Password', { exact: true }).fill(PASSWORD);
        await a.page.getByRole('button', { name: 'Sign in' }).click();
        await expect(a.page).toHaveURL(/\/dashboard$/);
        await expect(a.page.getByTestId('merchant-email')).toHaveText(merchantA.email);

        const rows = a.page.getByTestId('store-row');
        await expect(rows).toHaveCount(2);
        await expect(rows.filter({ hasText: alpha.name })).toContainText('Published');
        await expect(rows.filter({ hasText: beta.name })).toContainText('Draft');
        await expect(
          rows.filter({ hasText: alpha.name }).getByRole('link', { name: 'View storefront' }),
        ).toHaveAttribute('href', `/s/${alpha.slug}`);
        await expect(
          rows.filter({ hasText: beta.name }).getByRole('link', { name: 'View storefront' }),
        ).toHaveCount(0);
      });
    } finally {
      await a.context.close();
      await b.context.close();
    }
  });
});
