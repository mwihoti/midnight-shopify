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
