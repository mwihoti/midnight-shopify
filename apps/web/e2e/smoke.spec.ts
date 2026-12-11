import { expect, test } from '@playwright/test';

test.describe('landing', () => {
  test('renders the provisional name with the pre-alpha / testnet badge', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'VeilCommerce' })).toBeVisible();
    await expect(page.getByTestId('pre-alpha-badge')).toHaveText(
      'provisional name · pre-alpha · testnet only',
    );
  });

  test('states the trust boundary (payments settle with the provider)', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText(/payments settle with your provider/i).first()).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'What it is not' })).toBeVisible();
  });

  test('sends the security header baseline', async ({ request }) => {
    const response = await request.get('/');
    expect(response.ok()).toBe(true);
    expect(response.headers()['x-powered-by']).toBeUndefined();
    expect(response.headers()['x-content-type-options']).toBe('nosniff');
    expect(response.headers()['content-security-policy-report-only']).toContain(
      "default-src 'self'",
    );
  });
});

test.describe('pricing', () => {
  test('renders the hypothesis with a not-implemented label', async ({ page }) => {
    await page.goto('/pricing');
    await expect(page.getByRole('heading', { level: 1, name: 'Pricing' })).toBeVisible();
    await expect(page.getByTestId('pricing-status')).toContainText(/not implemented/i);
    await expect(page.getByTestId('tier-growth')).toContainText('$9');
    await expect(page.getByTestId('tier-business')).toContainText('$29');
  });
});

test.describe('M1 placeholders', () => {
  for (const path of ['/register', '/login', '/dashboard', '/admin']) {
    test(`${path} is an honest placeholder`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByText(/arrives in M1 \(multi-tenancy milestone\)/)).toBeVisible();
      await expect(page.locator('form')).toHaveCount(0);
    });
  }
});
