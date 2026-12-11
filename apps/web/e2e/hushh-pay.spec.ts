import { expect, test } from '@playwright/test';

import { HUSHH_SAMPLE_INSTRUCTIONS_JSON } from '../lib/hushh-sample-instructions';

// The developer preview of the "Pay with Hushh" island. Headless Chromium has no Midnight wallet, so the
// furthest the island can go is "No Midnight wallet detected" — reaching that state proves the Vite bundle
// (ledger-v9 + onchain-runtime WASM, top-level await) loads and runs in a real browser: the commitment
// check at mount time executes the compiled vault's pure circuit.
test.describe('/dev/hushh-pay (developer preview)', () => {
  test('renders the DEVELOPER PREVIEW badge, the testnet label and the privacy statement', async ({
    page,
  }) => {
    await page.goto('/dev/hushh-pay');
    await expect(page.getByTestId('developer-preview-badge')).toHaveText('DEVELOPER PREVIEW');
    await expect(page.getByTestId('hushh-testnet-badge')).toHaveText(
      'TESTNET · NIGHT has no monetary value',
    );
    await expect(page.getByTestId('hushh-privacy-statement')).toContainText(/unshielded NIGHT/);
  });

  test('mounts the island from the pasted sample and reaches "No Midnight wallet detected"', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.goto('/dev/hushh-pay');
    await page.getByTestId('hushh-instructions-json').fill(HUSHH_SAMPLE_INSTRUCTIONS_JSON);
    await page.getByTestId('hushh-mount').click();

    // The island bundle (~12 MB of WASM on first load) must load; the wrapper reports failures as text.
    await expect(page.getByTestId('pay-with-hushh')).toHaveAttribute('data-state', 'mounted', {
      timeout: 60_000,
    });
    await expect(page.getByTestId('pay-with-hushh-unavailable')).toHaveCount(0);

    const island = page.getByTestId('hushh-pay');
    await expect(island.getByTestId('hushh-pay-badge')).toHaveText(
      'TESTNET · NIGHT has no monetary value',
    );
    // Pure-circuit commitment check ran inside WASM.
    await expect(island.getByTestId('hushh-pay-verified')).toHaveText(
      'Instructions verified: the commitment matches the merchant key.',
    );
    await expect(island.getByTestId('hushh-pay-amount')).toContainText('5.000000 NIGHT');
    await expect(island.getByTestId('hushh-pay-no-wallet')).toContainText(
      'No Midnight wallet detected',
    );
    await expect(island.getByTestId('hushh-pay-privacy')).toContainText(/unshielded NIGHT/);
    await expect(island).toHaveAttribute('data-phase', 'no-wallet');
    expect(pageErrors).toEqual([]);
  });

  test('rejects tampered instructions in the browser (mainnet)', async ({ page }) => {
    await page.goto('/dev/hushh-pay');
    const tampered = JSON.stringify({
      ...(JSON.parse(HUSHH_SAMPLE_INSTRUCTIONS_JSON) as Record<string, string>),
      networkId: 'mainnet',
    });
    await page.getByTestId('hushh-instructions-json').fill(tampered);
    await page.getByTestId('hushh-mount').click();
    await expect(page.getByTestId('pay-with-hushh')).toHaveAttribute('data-state', 'mounted', {
      timeout: 60_000,
    });
    await expect(page.getByTestId('hushh-pay-error')).toContainText(/mainnet/);
    await expect(page.getByTestId('hushh-pay')).toHaveAttribute('data-phase', 'invalid');
  });

  test('sends wasm-unsafe-eval in the report-only CSP for this route only', async ({ request }) => {
    const dev = await request.get('/dev/hushh-pay');
    expect(dev.ok()).toBe(true);
    expect(dev.headers()['content-security-policy-report-only']).toContain("'wasm-unsafe-eval'");
    const landing = await request.get('/');
    expect(landing.headers()['content-security-policy-report-only']).not.toContain(
      "'wasm-unsafe-eval'",
    );
  });
});
