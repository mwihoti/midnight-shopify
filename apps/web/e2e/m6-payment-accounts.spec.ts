import { type Locator, type Page, expect, test } from '@playwright/test';

/**
 * Merchant payment-accounts page (M3 API, UI closed in M6) through the real browser UI: register
 * a merchant, create a store, add an on-chain watcher account, activate it, prove the
 * one-active-account-per-provider rule (second activation → conflict banner), then disable and
 * swap. Needs Postgres (the API runs in-process behind /api and the server actions).
 *
 * Rate limit budget (see e2e/m1-tenancy.spec.ts's header): this spec registers 1 user and never
 * logs in again, so a full run now spends 6 registrations of the 10/min auth budget.
 */

const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
const PASSWORD = `m6-payments-${suffix}-pw!`;
const merchant = { email: `m6-pay-${suffix}@example.com`, org: `Pay Org ${suffix}` };
const store = { name: `Pay Shop ${suffix}`, slug: `pay-shop-${suffix}` };

async function register(page: Page) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(merchant.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Organisation name').fill(merchant.org);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function createStore(page: Page): Promise<string> {
  await page.goto('/dashboard/stores/new');
  await page.getByLabel('Store name').fill(store.name);
  await page.getByLabel('Slug').fill(store.slug);
  await page.getByLabel('Currency').selectOption('USD');
  await page.getByRole('button', { name: 'Create store' }).click();
  await expect(page).toHaveURL(/\/dashboard\/[0-9a-f-]{36}\/settings(\?|$)/);
  const match = /\/dashboard\/([0-9a-f-]{36})\/settings/.exec(page.url());
  return match?.[1] ?? '';
}

function accountRow(page: Page, ref: string): Locator {
  return page.getByTestId('payment-accounts-table').getByRole('row').filter({ hasText: ref });
}

test('merchant adds, activates, conflicts and swaps payment accounts', async ({ page }) => {
  let storeId = '';

  await test.step('register and create a store', async () => {
    await register(page);
    storeId = await createStore(page);
    expect(storeId).not.toBe('');
  });

  await test.step('the store list links to the payments page; it starts empty', async () => {
    await page.goto('/dashboard');
    await page
      .getByRole('row')
      .filter({ hasText: store.name })
      .getByRole('link', { name: 'Payments' })
      .click();
    await expect(page).toHaveURL(new RegExp(`/dashboard/${storeId}/payments$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Payment accounts' })).toBeVisible();
    await expect(page.getByTestId('payment-accounts-empty')).toBeVisible();
  });

  await test.step('add an on-chain watcher account; it starts pending', async () => {
    await page.getByLabel('Provider', { exact: true }).selectOption('onchain-watcher');
    await page.getByLabel('Provider account reference').fill(`watcher-${suffix}`);
    await page.getByLabel('Payee wallet address').fill(`0x${'ab'.repeat(20)}`);
    await page.getByRole('button', { name: 'Add payment account' }).click();
    await expect(page.getByTestId('banner-created')).toBeVisible();
    const row = accountRow(page, `watcher-${suffix}`);
    await expect(row.getByTestId('account-status')).toHaveText('Pending');
    await expect(row.getByText('none')).toBeVisible(); // no API key was stored
  });

  await test.step('activate it', async () => {
    await accountRow(page, `watcher-${suffix}`)
      .getByRole('button', { name: 'Activate' })
      .click();
    await expect(page.getByTestId('banner-saved')).toBeVisible();
    await expect(
      accountRow(page, `watcher-${suffix}`).getByTestId('account-status'),
    ).toHaveText('Active');
  });

  await test.step('a second active account for the same provider is refused', async () => {
    await page.getByLabel('Provider', { exact: true }).selectOption('onchain-watcher');
    await page.getByLabel('Provider account reference').fill(`watcher2-${suffix}`);
    await page.getByLabel('Payee wallet address').fill(`0x${'cd'.repeat(20)}`);
    await page.getByRole('button', { name: 'Add payment account' }).click();
    await expect(page.getByTestId('banner-created')).toBeVisible();

    await accountRow(page, `watcher2-${suffix}`)
      .getByRole('button', { name: 'Activate' })
      .click();
    await expect(page.getByTestId('banner-error')).toBeVisible();
    await expect(page.getByTestId('banner-error')).toContainText('one active account per provider');
    await expect(
      accountRow(page, `watcher2-${suffix}`).getByTestId('account-status'),
    ).toHaveText('Pending');
  });

  await test.step('disable the first, then the second activates', async () => {
    await accountRow(page, `watcher-${suffix}`).getByRole('button', { name: 'Disable' }).click();
    await expect(page.getByTestId('banner-saved')).toBeVisible();
    await expect(
      accountRow(page, `watcher-${suffix}`).getByTestId('account-status'),
    ).toHaveText('Disabled');

    await accountRow(page, `watcher2-${suffix}`)
      .getByRole('button', { name: 'Activate' })
      .click();
    await expect(page.getByTestId('banner-saved')).toBeVisible();
    await expect(
      accountRow(page, `watcher2-${suffix}`).getByTestId('account-status'),
    ).toHaveText('Active');
  });

  await test.step('a hushh account validates its provider-specific fields', async () => {
    await page.getByLabel('Provider', { exact: true }).selectOption('hushh');
    await page.getByLabel('Provider account reference').fill(`shop-${suffix}.night`);
    await page.getByLabel('Recipient').fill(`shop-${suffix}.night`);
    await page.getByLabel('NIGHT per currency unit').fill('1,5');
    await page.getByRole('button', { name: 'Add payment account' }).click();
    await expect(page.getByText('Use a plain decimal number, like 2 or 0.5.')).toBeVisible();

    await page.getByLabel('NIGHT per currency unit').fill('0.5');
    await page.getByRole('button', { name: 'Add payment account' }).click();
    await expect(page.getByTestId('banner-created')).toBeVisible();
    await expect(
      accountRow(page, `shop-${suffix}.night`).getByTestId('account-status'),
    ).toHaveText('Pending');
  });
});
