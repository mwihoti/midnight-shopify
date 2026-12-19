import { type Page, type Route, expect, test } from '@playwright/test';

/**
 * The buyer privacy-credential panel (M5, plan section 6 step 7: separate from order delivery). Exercised on
 * the developer preview route, which mounts the same `CredentialPanel` the order status page uses, against a
 * fixed order and entitlement. The credential API is stubbed with page.route, so this spec needs no devnet,
 * no wallet and no database. The chain paths (claim signature acceptance, challenge verification, on-chain
 * proofs) are covered by the API and devnet integration tests, not here.
 *
 * Not covered here: the order status page's own credential section. It renders only for entitlement ids the
 * checkout DTO supplies, and that DTO does not carry them yet, so no real order can reach it.
 */

const STORE_SLUG = 'preview-store';
const ORDER_ID = '6f1c2b7e-3d4a-4b8c-9e0f-000000000001';
const ENTITLEMENT_ID = '6f1c2b7e-3d4a-4b8c-9e0f-000000000002';
const CREDENTIAL_PATH = `/api/v1/public/stores/${STORE_SLUG}/orders/${ORDER_ID}/entitlements/${ENTITLEMENT_ID}/credential`;
const PREVIEW_PATH = '/dev/credential-panel';

const CONTRACT_ADDRESS = 'ab'.repeat(32);

function descriptor(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    entitlementId: ENTITLEMENT_ID,
    scopeHex: '00'.repeat(32),
    networkId: 'undeployed',
    contractAddress: CONTRACT_ADDRESS,
    claimed: false,
    credentialStatus: null,
    ...overrides,
  };
}

async function stubDescriptor(page: Page, body: unknown): Promise<void> {
  await page.route(`**${CREDENTIAL_PATH}`, (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }),
  );
}

test.describe('buyer privacy credential panel (test network)', () => {
  test('reports the panel unavailable when the island bundle is not published', async ({
    page,
  }) => {
    await page.route('**/credentials/credential-panel.js', (route: Route) =>
      route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }),
    );
    await stubDescriptor(page, descriptor());
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(PREVIEW_PATH);
    await expect(page.getByTestId('credential-panel-host')).toHaveAttribute(
      'data-state',
      'failed',
      {
        timeout: 30_000,
      },
    );
    await expect(page.getByTestId('credential-panel-unavailable')).toContainText(
      'Credential panel unavailable',
    );
    await expect(page.getByTestId('credential-panel-unavailable')).toContainText(
      'credentials:sync',
    );
    expect(pageErrors).toEqual([]);
  });

  test('mounts the island and shows the claim step for an unclaimed entitlement', async ({
    page,
  }) => {
    await stubDescriptor(page, descriptor());
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(PREVIEW_PATH);
    await expect(page.getByTestId('credential-panel-host')).toHaveAttribute(
      'data-state',
      'mounted',
      {
        timeout: 60_000,
      },
    );
    const island = page.getByTestId('credential-panel');
    await expect(island).toBeVisible({ timeout: 60_000 });
    await expect(island.getByRole('heading', { name: 'Midnight credential' })).toBeVisible();
    await expect(island).toContainText('TESTNET · no monetary value');
    await expect(island).toContainText(/holder secret and salt stay in this browser/);
    await expect(island.getByTestId('credential-claim')).toHaveText('Claim credential');
    expect(pageErrors).toEqual([]);
  });

  test('says credentials are not enabled when the store has no contract address', async ({
    page,
  }) => {
    await stubDescriptor(page, descriptor({ contractAddress: null }));

    await page.goto(PREVIEW_PATH);
    const island = page.getByTestId('credential-panel');
    await expect(island.getByRole('alert')).toContainText(
      'Credentials are not enabled for this store yet.',
      { timeout: 60_000 },
    );
    await expect(island.getByTestId('credential-claim')).toHaveCount(0);
  });

  test('shows the order-not-found message when the descriptor is a 404', async ({ page }) => {
    await page.route(`**${CREDENTIAL_PATH}`, (route: Route) =>
      route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'NOT_FOUND', message: 'entitlement not found' } }),
      }),
    );

    await page.goto(PREVIEW_PATH);
    await expect(page.getByTestId('credential-panel').getByRole('alert')).toContainText(
      'This order or entitlement could not be found.',
      { timeout: 60_000 },
    );
  });
});
