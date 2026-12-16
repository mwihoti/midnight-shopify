/**
 * Server-cost a cart (M2 design §7.4, reused by checkout in M3).
 *
 * Shared by `/s/[slug]/cart` and `/s/[slug]/checkout`: both pages show the SAME server-computed
 * total for the SAME cookie, so they must call the quote endpoint the same way, including the
 * `sec-fetch-site` override explained below. Extracted rather than duplicated so the two pages
 * cannot drift.
 */
import type { CartQuoteBody, CartQuoteDto } from '@veilcommerce/shared';

import { apiCall } from '@/lib/api/server';

export interface CartQuoteResult {
  quote: CartQuoteDto | null;
  /** Readable reason the quote failed; `undefined` when `quote` is non-null. */
  message: string | undefined;
}

/**
 * Ask the server to cost the cookie.
 *
 * `sec-fetch-site` is overridden to `same-origin` for this one call. The CSRF guard refuses a
 * cookie-less POST whose browser headers say `cross-site`, and a visitor who follows a link from
 * another site into this page would carry exactly that on the *document* navigation, which
 * `apiCall` forwards by default. The injected request is not that navigation: it is initiated by
 * this server, on this origin, and the endpoint it reaches reads no identity at all (no session,
 * no cookie authority, no state change), so no ambient privilege can be borrowed through it.
 * Without the override an inbound link would turn into a `403 FORBIDDEN details.reason='csrf'`
 * error page for a buyer who did nothing wrong.
 *
 * A refusal of the cart itself (`400`, `404`, `422`) is a readable sentence and a cart the buyer
 * can still edit, never a thrown error: the usual cause is a product that was unpublished or
 * archived after it was added. Anything else follows the house rule and throws.
 */
export async function loadCartQuote(slug: string, body: CartQuoteBody): Promise<CartQuoteResult> {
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
