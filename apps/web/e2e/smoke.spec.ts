import { expect, test } from '@playwright/test';

test.describe('landing', () => {
  test('renders the provisional name with the pre-alpha / testnet badge', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'VeilCommerce' })).toBeVisible();
    await expect(page.getByTestId('pre-alpha-badge').first()).toHaveText(
      'provisional name · pre-alpha · testnet only',
    );
  });

  test('the roadmap reports the real milestone statuses', async ({ page }) => {
    // Asserted against the roadmap cards, which render `lib/milestones.ts`, rather than against the
    // hard-coded badge next to the heading: the badge is copy in `app/page.tsx` and the cards are
    // the data. M0 through M4 are done; M5 (Midnight privacy) is in progress (issuance/revocation
    // shipped, wallet connect and testnet deployment still open); M6 has not started yet.
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 2, name: 'Build status' })).toBeVisible();
    const roadmap = page.locator('section[aria-labelledby="roadmap"] li');
    await expect(roadmap).toHaveCount(7);
    await expect(roadmap.filter({ hasText: 'Foundation & spikes' })).toContainText('done');
    await expect(roadmap.filter({ hasText: 'Multi-tenancy' })).toContainText('done');
    await expect(roadmap.filter({ hasText: 'Product & storefront' })).toContainText('done');
    await expect(roadmap.filter({ hasText: 'Checkout' })).toContainText('done');
    await expect(roadmap.filter({ hasText: 'Delivery & operations' })).toContainText('done');
    await expect(roadmap.filter({ hasText: 'Midnight privacy' })).toContainText('in progress');
    await expect(roadmap.filter({ hasText: 'Pilot hardening' })).toContainText('planned');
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

test.describe('auth pages (M1)', () => {
  // Rendering only; the full register -> store -> public page flow lives in e2e/m1-tenancy.spec.ts.
  test('/register renders the registration form', async ({ page }) => {
    await page.goto('/register');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Create a merchant account' }),
    ).toBeVisible();
    await expect(page.locator('form[data-slot="register-form"]')).toHaveCount(1);
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(page.getByLabel('Password')).toBeVisible();
    await expect(page.getByLabel('Organisation name')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible();
  });

  test('/login renders the sign-in form', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await expect(page.locator('form[data-slot="login-form"]')).toHaveCount(1);
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(page.getByLabel('Password')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  });

  test('/dashboard without a session redirects to /login with a safe next', async ({ request }) => {
    const response = await request.get('/dashboard', { maxRedirects: 0 });
    expect([302, 307]).toContain(response.status());
    expect(response.headers()['location']).toMatch(/\/login\?next=%2Fdashboard$/);
  });
});

test.describe('M1 placeholders', () => {
  // /admin is still a placeholder after M0-M4: none of them add an admin role, and M4 shipped
  // delivery/operations without building the platform support view the plan never pinned to a
  // specific milestone row, so it now points at M6 (pilot hardening) rather than M4.
  test('/admin is an honest placeholder', async ({ page }) => {
    await page.goto('/admin');
    await expect(page.getByText(/arrives in M6 \(pilot hardening milestone\)/)).toBeVisible();
    await expect(page.locator('form')).toHaveCount(0);
  });
});
