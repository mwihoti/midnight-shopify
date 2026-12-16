import { CART_COOKIE_NAME, type CartQuoteDto, type PublicStoreDto } from '@veilcommerce/shared';
import { Alert, AlertDescription, AlertTitle } from '@veilcommerce/ui';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';

import { StorefrontCart, StorefrontCartEmpty } from '@/components/storefront-cart';
import { apiCall } from '@/lib/api/server';
import { readCartCookie } from '@/lib/cart/cookie';
import { loadCartQuote } from '@/lib/cart/quote';
import { CART_ERROR_MESSAGES, parseCartFlags } from '@/lib/cart/routes';
import { parsePublicSlugParam } from '@/lib/stores/routes';

/** The cart is a cookie and the totals are recomputed per request; nothing here is cached. */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Cart' };

interface CartPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** `GET /v1/public/stores/:slug`: the cart page exists only for a published store. */
const loadPublicStore = cache(async (slug: string): Promise<PublicStoreDto | null> => {
  const result = await apiCall<PublicStoreDto>(`/v1/public/stores/${encodeURIComponent(slug)}`);
  if (result.ok) return result.data;
  if (result.status === 404) return null;
  throw new Error(
    `GET /v1/public/stores/${slug} failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
  );
});

/**
 * Public cart (M2 design §7.4, §8.3).
 *
 * The cart is **not** server state: the `vc_cart` cookie holds slugs and quantities, this page
 * posts them to `POST /v1/public/stores/:slug/cart/quote`, and every number rendered is the
 * server's own — re-read from the current product rows and costed by `computeCartTotal`. No total
 * is ever computed in the browser or taken from the cookie.
 *
 * Quantity edit and remove are server actions (`./actions.ts`), because a cookie cannot be set
 * while a page renders. Their outcome arrives back here as a one-shot query flag.
 *
 * A cookie that does not parse, does not match this store or breaks a cap is read as an empty cart
 * by `readCartCookie` rather than repaired, so a hand-edited cookie can only ever cost its owner
 * their own cart.
 */
export default async function CartPage({ params, searchParams }: CartPageProps) {
  const slug = parsePublicSlugParam((await params).slug);
  if (slug === undefined) notFound();
  const flags = parseCartFlags(await searchParams);

  const store = await loadPublicStore(slug);
  if (store === null) notFound();

  const jar = await cookies();
  const cart = readCartCookie(jar.get(CART_COOKIE_NAME)?.value, slug);

  let quote: CartQuoteDto | null = null;
  let quoteError: string | undefined;
  if (cart.lines.length > 0) {
    const loaded = await loadQuote(slug, { storeSlug: cart.storeSlug, lines: cart.lines });
    quote = loaded.quote;
    quoteError = loaded.message;
  }

  return (
    <section className="mx-auto max-w-page space-y-6 px-gutter py-12" data-slot="cart-page">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Cart</h1>
        <p className="text-sm text-muted-foreground" data-testid="cart-store-name">
          {store.name}
        </p>
      </div>

      {flags.added ? <CartBanner testId="banner-added" text="Added to your cart." /> : null}
      {flags.updated ? <CartBanner testId="banner-updated" text="Quantity updated." /> : null}
      {flags.removed ? <CartBanner testId="banner-removed" text="Removed from your cart." /> : null}
      {flags.error === undefined ? null : (
        <Alert variant="destructive" data-testid="banner-error">
          <AlertTitle>The cart was not changed</AlertTitle>
          <AlertDescription>{CART_ERROR_MESSAGES[flags.error]}</AlertDescription>
        </Alert>
      )}

      {cart.lines.length === 0 ? (
        <StorefrontCartEmpty storeSlug={slug} />
      ) : (
        <StorefrontCart storeSlug={slug} quote={quote} lines={cart.lines} quoteError={quoteError} />
      )}
    </section>
  );
}

function CartBanner({ testId, text }: { testId: string; text: string }) {
  return (
    <Alert variant="success" data-testid={testId}>
      <AlertDescription>{text}</AlertDescription>
    </Alert>
  );
}

/**
 * Ask the server to cost the cookie.
 *
 * `sec-fetch-site` is overridden for this one call. The CSRF guard refuses a cookie-less POST whose
 * browser headers say `cross-site`, and a visitor who follows a link from another site into this
 * page would carry exactly that on the *document* navigation — which `apiCall` forwards. The
 * injected request is not that navigation: it is initiated by this server, on this origin, and the
 * endpoint it reaches reads no identity at all (no session, no cookie authority, no state change),
 * so no ambient privilege can be borrowed through it. Without the override an inbound link would
 * turn into a `403 FORBIDDEN details.reason='csrf'` error page for a buyer who did nothing wrong.
 *
 * A refusal of the cart itself (`400`, `404`, `422`) is a readable sentence and a cart the buyer can
 * still edit, never a thrown error: the usual cause is a product that was unpublished or archived
 * after it was added. Anything else follows the house rule and throws.
 */
async function loadQuote(
  slug: string,
  body: CartQuoteBody,
): Promise<{ quote: CartQuoteDto | null; message: string | undefined }> {
  const path = `/v1/public/stores/${encodeURIComponent(slug)}/cart/quote`;
  const result = await apiCall<CartQuoteDto>(path, {
    method: 'POST',
    body,
    headers: { 'sec-fetch-site': 'same-origin' },
  });
  if (result.ok) return { quote: result.data, message: undefined };

  if (result.status === 404 || result.status === 422 || result.status === 400) {
    const productSlug = result.error.details?.['productSlug'];
    const named =
      typeof productSlug === 'string'
        ? `“${productSlug}” is no longer on sale in this store.`
        : 'A product in this cart is no longer on sale in this store.';
    return { quote: null, message: `${named} Remove it to price the rest of the cart.` };
  }

  throw new Error(
    `POST ${path} failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
  );
}
