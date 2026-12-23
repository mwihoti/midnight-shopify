import { fileURLToPath } from 'node:url';

import { type Page, expect, test } from '@playwright/test';

/**
 * The M2 acceptance gate through the real browser UI (plan §8, M2 design §8.4):
 * **a merchant uploads a PDF and publishes; a public buyer sees the product but cannot download it
 * without purchase.**
 *
 * One serial flow, because every step depends on the one before it and a named step is what makes a
 * failure readable:
 *
 *   (a) register a merchant, create a store, publish it;
 *   (b) create a draft product — publishing is REFUSED while no file is verified, and the product
 *       is not public;
 *   (c) upload an ELF binary named `.pdf` — the server quarantines it and it does NOT make the
 *       product publishable;
 *   (d) upload the real 607-byte PDF — the server verifies it and the product publishes;
 *   (e) a FRESH browser context with no session and no cookies sees the product on `/s/<slug>`;
 *   (f) nothing in that page's DOM addresses the bytes;
 *   (g) add to cart: the total is the server's own and is correct.
 *
 * The bytes travel through the real upload component (`components/asset-upload.tsx`): pick a file ->
 * `POST …/assets/upload-intent` -> `PUT intent.url` with `intent.headers` -> `POST …/complete`.
 * With `STORAGE_DRIVER=fs` (the default) `intent.url` is the API's own dev sink at
 * `/api/v1/uploads/:token`; with `s3` it would be a presigned R2 URL and the browser code is
 * identical (ADR-0012 decision 2).
 *
 * Needs Postgres (the API runs in-process behind `/api`) and a storage driver: `STORAGE_SINK_SECRET`
 * must be set for `fs`/`memory`, otherwise the asset routes answer `503` and step (c) fails with
 * "File storage is not configured". CI gets it from `cp .env.example .env`.
 *
 * Rate-limit budget: `POST /v1/auth/register` allows 10/min/IP and the API allows 120 req/min/IP
 * globally (`apps/api/src/server.ts`). This spec registers ONE account and issues roughly sixty
 * API requests end to end, most of them page renders. `e2e/m2-tenancy.spec.ts` registers two more
 * and `e2e/m1-tenancy.spec.ts` two plus two logins, so a full run spends 5 registrations and 2
 * logins; with `workers: 1` on CI they are sequential, but a retried run can crowd one minute. Do
 * not add account steps here without recounting.
 *
 * **This spec is not the only enforcement.** The Playwright job is `continue-on-error: true` until
 * M6, so the same properties are asserted again against a real Postgres in
 * `apps/api/src/products.integration.test.ts`, `assets.integration.test.ts` and
 * `public-catalog.integration.test.ts` (publish precondition, quarantine, no `object_key` in any
 * public body, server-computed cart totals).
 */

const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
const PASSWORD = `m2-catalogue-${suffix}-pw!`;

const merchant = { email: `m2-cat-${suffix}@example.com`, org: `Catalogue Org ${suffix}` };
const store = { name: `Catalogue ${suffix}`, slug: `m2cat-${suffix}` };
const product = {
  title: `Atlas Poster ${suffix}`,
  slug: `poster-${suffix}`,
  price: '12.50',
  description: 'A printable A3 poster.\nTwo plain-text lines, no markup.',
};
const QUANTITY = 2;
/** 12.50 USD x 2, as `formatMoney` renders it. The server computes it; the browser never does. */
const EXPECTED_TOTAL = '25.00 USD';
const EXPECTED_UNIT = '12.50 USD';

const FIXTURES = fileURLToPath(new URL('fixtures/', import.meta.url));
const GOOD_PDF = `${FIXTURES}sample-product.pdf`;
const DISGUISED_PDF = `${FIXTURES}disguised-executable.pdf`;

/**
 * SHA-256 of `sample-product.pdf`, which `complete` recomputes from the stored bytes and persists in
 * `product_assets.content_hash`. It must never reach a public page: it is a handle on the object.
 */
const ASSET_SHA256 = 'defec04195b9ce9314190ea354231063569a541155b13ff751715893913f65e4';

/**
 * Substrings that would mean the storefront published an address for the bytes. `stores/` is the
 * object-key prefix of M2 design §3.1, `/v1/uploads` the dev sink, `upload-intent` the issuing
 * route, `.veilcommerce/assets` the `fs` driver's root and `r2.cloudflarestorage` the bucket host.
 */
const FORBIDDEN_SUBSTRINGS = [
  'stores/',
  '/v1/uploads',
  'upload-intent',
  '.veilcommerce',
  'r2.cloudflarestorage',
  'object_key',
  'objectKey',
  ASSET_SHA256,
] as const;

const PRODUCT_URL = (storeSlug: string, productSlug: string) =>
  `/s/${storeSlug}/products/${productSlug}`;

async function register(page: Page) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(merchant.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Organisation name').fill(merchant.org);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('merchant-email')).toHaveText(merchant.email);
}

/** Upload one file through the real component and return once the component has reported back. */
async function upload(page: Page, filePath: string) {
  await page.getByLabel('Add a file').setInputFiles(filePath);
  await page.getByRole('button', { name: 'Upload file' }).click();
}

test.describe('M2 gate (upload a PDF, publish, a buyer cannot reach the bytes)', () => {
  // Two uploads, a dozen navigations and a production server: the default 30 s is far too tight.
  test.describe.configure({ timeout: 240_000 });

  test('a merchant publishes a PDF product; an anonymous buyer sees it but cannot download it', async ({
    browser,
  }) => {
    const merchantContext = await browser.newContext();
    const merchantPage = await merchantContext.newPage();
    let productUrl = '';

    try {
      await test.step('(a) the merchant registers, creates a store and publishes it', async () => {
        await register(merchantPage);

        await merchantPage.goto('/dashboard/stores/new');
        await merchantPage.getByLabel('Store name').fill(store.name);
        await merchantPage.getByLabel('Slug').fill(store.slug);
        await merchantPage.getByLabel('Currency').selectOption('USD');
        await merchantPage.getByRole('button', { name: 'Create store' }).click();
        // 60s: the dev server compiles the settings route on the first visit (same budget as m3's
        // first-visit navigations); the 5s default loses that race on a cold compile cache.
        await expect(merchantPage).toHaveURL(/\/dashboard\/[0-9a-f-]{36}\/settings\?created=1$/, {
          timeout: 60_000,
        });

        // `exact`: a published store offers "Unpublish", which a substring match would count.
        await merchantPage.getByRole('button', { name: 'Publish', exact: true }).click();
        await expect(merchantPage).toHaveURL(/\/settings\?saved=1$/);
        await expect(merchantPage.locator('[data-slot="store-status-pill"]')).toHaveText(
          'Published',
        );
      });

      await test.step('(b) a draft product cannot be published without a verified file', async () => {
        const storeId = /\/dashboard\/([0-9a-f-]{36})\//.exec(merchantPage.url())?.[1];
        expect(storeId, 'the settings URL carries the store id').toBeDefined();

        await merchantPage.goto(`/dashboard/${storeId}/products`);
        await expect(merchantPage.getByTestId('product-list-empty')).toBeVisible();
        await merchantPage.getByRole('link', { name: 'Create your first product' }).click();
        await expect(merchantPage).toHaveURL(/\/products\/new$/);

        await merchantPage.getByLabel('Product title').fill(product.title);
        await merchantPage.getByLabel('Slug').fill(product.slug);
        await merchantPage.getByLabel('Price').fill(product.price);
        await merchantPage.getByLabel('Description').fill(product.description);
        await merchantPage.getByRole('button', { name: 'Create product' }).click();

        // 60s: first visit to the product page compiles it (cold dev-server compile cache).
        await expect(merchantPage).toHaveURL(
          /\/dashboard\/[0-9a-f-]{36}\/products\/[0-9a-f-]{36}\?created=1$/,
          { timeout: 60_000 },
        );
        await expect(merchantPage.getByTestId('banner-created')).toBeVisible();
        await expect(merchantPage.locator('[data-slot="product-status-pill"]')).toHaveText('Draft');
        await expect(merchantPage.getByTestId('asset-list-empty')).toBeVisible();
        productUrl = merchantPage.url().replace(/\?created=1$/, '');

        // The precondition of M2 design §7.5: 422 -> `?error=needs_asset`, a readable banner, never
        // an unhandled throw and never a published product.
        await merchantPage.getByRole('button', { name: 'Publish', exact: true }).click();
        await expect(merchantPage).toHaveURL(/\?error=needs_asset$/);
        await expect(merchantPage.getByTestId('banner-error')).toContainText(
          'needs at least one verified file before it can be published',
        );
        await expect(merchantPage.locator('[data-slot="product-status-pill"]')).toHaveText('Draft');

        // And a draft product is not public, even though the store is.
        const draftResponse = await merchantPage.goto(PRODUCT_URL(store.slug, product.slug));
        expect(draftResponse?.status()).toBe(404);
        await expect(
          merchantPage.getByRole('heading', {
            level: 1,
            name: 'No published product at this address',
          }),
        ).toBeVisible();
      });

      await test.step('(c) an ELF binary named .pdf is quarantined and stays unusable', async () => {
        await merchantPage.goto(productUrl);
        await upload(merchantPage, DISGUISED_PDF);

        // The server read the stored bytes back, found no `%PDF-` signature, deleted the object and
        // kept a `quarantined` row with a machine-readable reason (M2 design §3.4).
        const uploadError = merchantPage.getByTestId('asset-upload-error');
        await expect(uploadError).toBeVisible({ timeout: 60_000 });
        await expect(uploadError).toContainText('do not match the chosen file type');
        await expect(merchantPage.getByTestId('asset-upload-done')).toHaveCount(0);

        const quarantined = merchantPage.locator(
          '[data-testid="asset-row"]:has([data-slot="asset-state-pill"][data-state="quarantined"])',
        );
        await expect(quarantined).toHaveCount(1);
        await expect(quarantined.getByTestId('asset-quarantine-reason')).toContainText(
          'rejected and deleted',
        );

        // A quarantined file is not a file: the publish precondition is still unmet, and the panel
        // still says so. (The 422 itself was proved in (b); re-clicking Publish here would only
        // spend two more page renders against the API's 120 req/min/IP budget.)
        await expect(merchantPage.getByTestId('asset-publish-hint')).toBeVisible();
        await expect(merchantPage.locator('[data-slot="product-status-pill"]')).toHaveText('Draft');
      });

      await test.step('(d) the real PDF is verified and the product publishes', async () => {
        // No reload: the panel re-rendered through `router.refresh()`, so this is version 2 of the
        // same product and the quarantined version 1 is still listed beside it.
        await upload(merchantPage, GOOD_PDF);

        const done = merchantPage.getByTestId('asset-upload-done');
        await expect(done).toBeVisible({ timeout: 60_000 });
        await expect(done).toContainText('sample-product.pdf was verified');
        await expect(merchantPage.getByTestId('asset-upload-error')).toHaveCount(0);

        const verified = merchantPage.locator(
          '[data-testid="asset-row"]:has([data-slot="asset-state-pill"][data-state="verified"])',
        );
        await expect(verified).toHaveCount(1);
        await expect(verified).toContainText('sample-product.pdf');
        await expect(verified).toContainText('607 bytes');
        await expect(verified).toContainText('v2');
        // Versions are immutable and additive: the quarantined v1 is still there beside the new one.
        await expect(merchantPage.getByTestId('asset-row')).toHaveCount(2);
        await expect(merchantPage.getByTestId('asset-publish-hint')).toHaveCount(0);

        await merchantPage.getByRole('button', { name: 'Publish', exact: true }).click();
        await expect(merchantPage).toHaveURL(/\?saved=1$/);
        await expect(merchantPage.locator('[data-slot="product-status-pill"]')).toHaveText(
          'Published',
        );
        await expect(merchantPage.getByTestId('store-not-published')).toHaveCount(0);
        await expect(
          merchantPage.getByRole('link', { name: 'View on storefront' }),
        ).toHaveAttribute('href', PRODUCT_URL(store.slug, product.slug));
      });
    } finally {
      await merchantContext.close();
    }

    // A context of its own: no session cookie, no cart cookie, nothing carried over from above.
    const buyerContext = await browser.newContext();
    const buyer = await buyerContext.newPage();

    try {
      await test.step('(e) an anonymous buyer with no cookies sees the product', async () => {
        expect(await buyerContext.cookies(), 'the buyer context starts with no cookies').toEqual(
          [],
        );

        const storefront = await buyer.goto(`/s/${store.slug}`);
        expect(storefront?.status()).toBe(200);
        expect(
          (await buyerContext.cookies()).map((c) => c.name),
          'the storefront sets no session cookie',
        ).not.toContain('vc_session');

        const card = buyer.locator(
          `[data-testid="product-card"][data-product-slug="${product.slug}"]`,
        );
        await expect(card).toBeVisible();
        await expect(card.getByTestId('product-price')).toHaveText(EXPECTED_UNIT);

        await card.getByRole('link', { name: 'View product' }).click();
        await expect(buyer).toHaveURL(new RegExp(`${PRODUCT_URL(store.slug, product.slug)}$`));
        await expect(buyer.getByTestId('product-title')).toHaveText(product.title);
        await expect(buyer.getByTestId('product-price')).toHaveText(EXPECTED_UNIT);
        await expect(buyer.getByTestId('product-description')).toContainText('printable A3 poster');

        // The metadata the gate allows: name, size and type as TEXT.
        const asset = buyer.getByTestId('product-asset');
        await expect(asset).toHaveCount(1);
        await expect(asset).toContainText('sample-product.pdf');
        await expect(asset).toContainText('607 bytes');
        await expect(asset).toContainText('application/pdf');
      });

      await test.step('(f) nothing in the product page addresses the bytes', async () => {
        // Every attribute of every element, not only the visible links: a `data-*` attribute, an
        // `img src` or a `form action` would be just as good an address as an `href`.
        const attributes = await buyer.evaluate(() =>
          Array.from(document.querySelectorAll('*')).flatMap((element) =>
            Array.from(element.attributes).map((attribute) => ({
              element: element.tagName.toLowerCase(),
              name: attribute.name.toLowerCase(),
              value: attribute.value,
            })),
          ),
        );
        expect(attributes.length).toBeGreaterThan(20);

        for (const forbidden of FORBIDDEN_SUBSTRINGS) {
          const hits = attributes.filter((a) =>
            a.value.toLowerCase().includes(forbidden.toLowerCase()),
          );
          expect(hits, `no attribute may contain "${forbidden}"`).toEqual([]);
        }

        // `.pdf` as a LINK TARGET. The file name itself is legitimate text on this page, so the
        // check is on the attributes that a browser can navigate or fetch, plus every `data-*`.
        const TARGET_ATTRIBUTES = new Set([
          'href',
          'src',
          'srcset',
          'action',
          'formaction',
          'ping',
          'poster',
          'data',
          'content',
          'cite',
        ]);
        const targets = attributes.filter(
          (a) => TARGET_ATTRIBUTES.has(a.name) || a.name.startsWith('data-'),
        );
        for (const target of targets) {
          expect(
            target.value,
            `${target.element}[${target.name}] must not target a file`,
          ).not.toMatch(/\.(pdf|zip|epub|png|jpe?g|mp3|mp4|txt|md)(\?|#|$)/i);
        }

        // The whole serialised document, inline scripts (the RSC payload) included: a leak in the
        // flight data would never show up as an attribute.
        const html = await buyer.content();
        for (const forbidden of FORBIDDEN_SUBSTRINGS) {
          expect(html.toLowerCase(), `the DOM may not contain "${forbidden}"`).not.toContain(
            forbidden.toLowerCase(),
          );
        }
        // A tenant-prefixed object key in any form (`stores/<uuid>/products/…`), and any id at all:
        // `PublicProductDto` carries no product id, store id or asset id by construction.
        expect(html).not.toMatch(/stores\/[0-9a-f]{8}-[0-9a-f]{4}/i);
        expect(html).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);

        // And the page says so in plain language, rather than silently omitting a download button.
        await expect(buyer.getByText('Files are not downloadable from this page')).toBeVisible();
      });

      await test.step('(g) the cart total is the server’s and is correct', async () => {
        await buyer.getByLabel('Quantity').fill(String(QUANTITY));
        await buyer.getByRole('button', { name: 'Add to cart' }).click();

        await expect(buyer).toHaveURL(new RegExp(`/s/${store.slug}/cart\\?added=1$`));
        await expect(buyer.getByTestId('banner-added')).toBeVisible();

        const line = buyer.getByTestId('cart-line');
        await expect(line).toHaveCount(1);
        await expect(line.getByTestId('cart-line-title')).toHaveText(product.title);
        await expect(line.getByTestId('cart-line-total')).toHaveText(EXPECTED_TOTAL);
        await expect(buyer.getByTestId('cart-item-count')).toHaveText(String(QUANTITY));
        await expect(buyer.getByTestId('cart-subtotal')).toHaveText(EXPECTED_TOTAL);
        await expect(buyer.getByTestId('cart-total')).toHaveText(EXPECTED_TOTAL);

        // The cookie holds slugs and quantities only, so the total cannot have come from it: it is
        // `POST /v1/public/stores/:slug/cart/quote` recomputing from the current product rows.
        const cartCookie = (await buyerContext.cookies()).find((c) => c.name === 'vc_cart');
        expect(cartCookie, 'the cart lives in the vc_cart cookie').toBeDefined();
        const cookieValue = decodeURIComponent(cartCookie?.value ?? '');
        expect(cookieValue).toContain(product.slug);
        expect(cookieValue).not.toContain('1250');
        expect(cookieValue.toLowerCase()).not.toContain('price');

        // Checkout is M3: a priced cart gets a working link to the checkout page.
        const checkout = buyer.getByTestId('checkout-button');
        await expect(checkout).toBeEnabled();
        await expect(checkout).toHaveText('Checkout');
        await expect(checkout).toHaveAttribute('href', `/s/${store.slug}/checkout`);

        // The cart page is no download route either.
        const cartHtml = await buyer.content();
        for (const forbidden of FORBIDDEN_SUBSTRINGS) {
          expect(cartHtml.toLowerCase()).not.toContain(forbidden.toLowerCase());
        }
      });
    } finally {
      await buyerContext.close();
    }
  });
});
