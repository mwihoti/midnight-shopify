import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { signFakeWebhookPayload } from '@veilcommerce/payments';
import { type Page, expect, test } from '@playwright/test';

/**
 * The M3 acceptance gate through the real browser UI and the real HTTP bridge (plan §8, M3 design
 * §6): **real sandbox payment settles; invalid/duplicate webhooks and incorrect amounts cannot
 * fulfill.**
 *
 * `fake` is the only adapter this environment can exercise end to end (docs/M3_DESIGN.md §1:
 * `request-network` / `onchain-watcher` / `hushh` are OWNER-BLOCKED from live exercise) and stands
 * in for "a real sandbox payment": the pipeline it proves (checkout -> signed webhook ->
 * settlement, applied through the exact same `decideSettlement` every adapter feeds) is the one
 * every other adapter shares.
 *
 * One serial flow:
 *   (a) a merchant registers, creates and publishes a store, uploads and publishes a product
 *       (the real upload component, same as `m2-catalogue.spec.ts`);
 *   (b) an anonymous buyer adds it to the cart and checks out through `/s/<slug>/checkout`, landing
 *       on the order-status page `pending_payment`, with pay instructions and a "Simulation" badge;
 *   (c) a webhook reporting the WRONG amount is delivered straight to the running server
 *       (`POST /api/v1/webhooks/fake/:storeId`, the same bridge path the browser's own requests go
 *       through) - the order-status page, reloaded, shows `Payment exception`, never `Paid`;
 *   (d) a SECOND checkout (same buyer, fresh cart) is settled by a webhook reporting the EXACT
 *       expected amount - the order-status page shows `Paid`;
 *   (e) delivering that SAME webhook a second time is acknowledged (200) but changes nothing - the
 *       page still shows `Paid`, not a second settlement or an error.
 *
 * Webhooks are signed with `signFakeWebhookPayload` using the server's own `PAYMENT_WEBHOOK_SECRET`
 * (read directly from `.env`, falling back to the tracked `.env.example`, exactly like every other
 * value this process never receives from the webServer's own environment - see
 * `apps/api/src/test-env.ts`'s equivalent pattern). The webhook endpoint takes no session cookie and
 * no `origin`/`sec-fetch-site` header, so the CSRF guard's "neither header present = not a browser
 * form post" row allows it (`apps/api/src/plugins/csrf.ts`) - this is deliberately NOT a page
 * action, because a real provider's webhook never carries either.
 *
 * **This spec is not the only enforcement.** The same properties are asserted again, with more
 * cases (invalid signature, idempotent retry, a different idempotency key, 503 with no payment
 * account), against a real Postgres in `apps/api/src/checkout.integration.test.ts` and, for
 * discovery by polling rather than by webhook, `apps/worker/src/reconcile/payment-sweep.integration.test.ts`.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** `.env` first (what the webServer actually loaded), `.env.example` as the tracked fallback. */
function readEnvVar(name: string): string {
  for (const file of ['.env', '.env.example']) {
    let text: string;
    try {
      text = readFileSync(`${REPO_ROOT}${file}`, 'utf8');
    } catch {
      continue;
    }
    const match = new RegExp(`^${name}=(.*)$`, 'm').exec(text);
    if (match) {
      const value = (match[1] ?? '').split('#')[0]?.trim() ?? '';
      if (value.length > 0) return value;
    }
  }
  throw new Error(`${name} not found in .env or .env.example`);
}

const PAYMENT_WEBHOOK_SECRET = readEnvVar('PAYMENT_WEBHOOK_SECRET');

const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
const PASSWORD = `m3-checkout-${suffix}-pw!`;

const merchant = { email: `m3-cko-${suffix}@example.com`, org: `Checkout Org ${suffix}` };
const store = { name: `Checkout ${suffix}`, slug: `m3cko-${suffix}` };
const product = {
  title: `Signal Report ${suffix}`,
  slug: `report-${suffix}`,
  price: '10.00',
  description: 'A one-page market report, delivered as a PDF.',
};
/** USDC 1:1 from a USD store at 6 decimals (`usdMinorToUsdcBaseUnits`, `routes/v1/checkout.ts`). */
const EXPECTED_USDC_BASE_UNITS = 10_000_000n;

const FIXTURES = fileURLToPath(new URL('fixtures/', import.meta.url));
const GOOD_PDF = `${FIXTURES}sample-product.pdf`;

async function register(page: Page) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(merchant.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Organisation name').fill(merchant.org);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function upload(page: Page, filePath: string) {
  await page.getByLabel('Add a file').setInputFiles(filePath);
  await page.getByRole('button', { name: 'Upload file' }).click();
}

interface SignedWebhook {
  rawBody: Buffer;
  headers: Record<string, string>;
}

function signSettlement(
  providerInvoiceId: string,
  eventId: string,
  receivedBaseUnits: bigint,
): SignedWebhook {
  return signFakeWebhookPayload(PAYMENT_WEBHOOK_SECRET, {
    eventId,
    providerInvoiceId,
    type: 'payment.settled',
    state: 'settled',
    received: {
      asset: 'USDC',
      network: 'fake-simulation',
      amountBaseUnits: receivedBaseUnits,
      decimals: 6,
    },
  });
}

test.describe('M3 gate (checkout, a signed webhook settles it, wrong amounts and replays cannot)', () => {
  test.describe.configure({ timeout: 240_000 });

  test('a merchant publishes a paid product; a buyer checks out and the right webhook settles it, the wrong one and a replay do not', async ({
    browser,
    request,
  }) => {
    const merchantContext = await browser.newContext();
    const merchantPage = await merchantContext.newPage();
    let storeId = '';

    try {
      await test.step('(a) merchant: register, publish a store, publish a product', async () => {
        await register(merchantPage);

        await merchantPage.goto('/dashboard/stores/new');
        await merchantPage.getByLabel('Store name').fill(store.name);
        await merchantPage.getByLabel('Slug').fill(store.slug);
        await merchantPage.getByLabel('Currency').selectOption('USD');
        await merchantPage.getByRole('button', { name: 'Create store' }).click();
        await expect(merchantPage).toHaveURL(/\/dashboard\/[0-9a-f-]{36}\/settings\?created=1$/);
        storeId = /\/dashboard\/([0-9a-f-]{36})\//.exec(merchantPage.url())?.[1] ?? '';
        expect(storeId, 'the settings URL carries the store id').not.toBe('');

        await merchantPage.getByRole('button', { name: 'Publish', exact: true }).click();
        await expect(merchantPage).toHaveURL(/\/settings\?saved=1$/);

        await merchantPage.goto(`/dashboard/${storeId}/products`);
        await merchantPage.getByRole('link', { name: 'Create your first product' }).click();
        await merchantPage.getByLabel('Product title').fill(product.title);
        await merchantPage.getByLabel('Slug').fill(product.slug);
        await merchantPage.getByLabel('Price').fill(product.price);
        await merchantPage.getByLabel('Description').fill(product.description);
        await merchantPage.getByRole('button', { name: 'Create product' }).click();
        await expect(merchantPage).toHaveURL(/\?created=1$/);
        const productUrl = merchantPage.url().replace(/\?created=1$/, '');

        await upload(merchantPage, GOOD_PDF);
        await expect(merchantPage.getByTestId('asset-upload-done')).toBeVisible({
          timeout: 60_000,
        });

        await merchantPage.getByRole('button', { name: 'Publish', exact: true }).click();
        await expect(merchantPage).toHaveURL(/\?saved=1$/);
        expect(productUrl).toContain(storeId);
      });
    } finally {
      await merchantContext.close();
    }

    const buyerContext = await browser.newContext();
    const buyer = await buyerContext.newPage();

    try {
      async function addToCartAndCheckout(): Promise<void> {
        await buyer.goto(`/s/${store.slug}/products/${product.slug}`);
        await buyer.getByRole('button', { name: 'Add to cart' }).click();
        await expect(buyer).toHaveURL(new RegExp(`/s/${store.slug}/cart\\?added=1$`));

        await buyer.getByTestId('checkout-button').click();
