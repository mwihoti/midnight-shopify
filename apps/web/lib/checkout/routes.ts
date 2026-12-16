/**
 * Checkout and buyer order-status route helpers (M3 design, docs/M3_DESIGN.md), mirroring
 * `lib/cart/routes.ts` / `lib/products/routes.ts`: every outcome of `POST .../checkout` travels in
 * a one-shot `?error=<code>` on the redirect back to `/checkout`, because there is no
 * `revalidatePath` anywhere in `apps/web`.
 *
 * Pure; unit tested in `routes.test.ts`. Keep it free of `next/*` imports so the `'use server'`
 * action module and the server component page can both import it.
 */
import { storePath } from '../site';

export type CheckoutErrorCode =
  | 'invalid'
  | 'not_found'
  | 'unpriceable'
  | 'conflict'
  | 'rate_limited'
  | 'not_implemented'
  | 'unavailable'
  | 'payment_unavailable'
  | 'failed';

export interface CheckoutFlags {
  error?: CheckoutErrorCode | undefined;
}

export interface ParsedCheckoutFlags {
  error: CheckoutErrorCode | undefined;
}

const CHECKOUT_ERROR_CODES: ReadonlySet<string> = new Set<CheckoutErrorCode>([
  'invalid',
  'not_found',
  'unpriceable',
  'conflict',
  'rate_limited',
  'not_implemented',
  'unavailable',
  'payment_unavailable',
  'failed',
]);

/**
 * Readable text for every checkout refusal, shown in an `Alert`. Nothing here throws into an error
 * boundary (M2 design §8.3's rule, carried into M3): a buyer who hits a limit or a stale cart must
 * read a sentence.
 */
export const CHECKOUT_ERROR_MESSAGES: Readonly<Record<CheckoutErrorCode, string>> = {
  invalid: 'This cart could not be checked out. Go back to your cart and try again.',
  not_found: 'This store is no longer available for checkout.',
  unpriceable: 'A product in this cart is no longer available. Go back to your cart to fix it.',
  conflict:
    'This checkout was already started with a different payment method. Reload this page and try again.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  not_implemented: 'That payment method is not available for this store yet. Choose another.',
  unavailable: 'The payment service is unavailable right now. Try again shortly.',
  payment_unavailable:
    "This store hasn't finished setting up that payment method. Choose another payment method or contact the merchant.",
  failed: 'The order could not be placed. Try again shortly.',
};

/** `/s/<slug>/checkout` with an optional one-shot error flag. */
export function checkoutPath(storeSlug: string, flags: CheckoutFlags = {}): string {
  const query = new URLSearchParams();
  if (flags.error !== undefined) query.set('error', flags.error);
  const encoded = query.toString();
  return `${storePath(storeSlug)}/checkout${encoded === '' ? '' : `?${encoded}`}`;
}

/** `/s/<slug>/orders/<orderId>`: where checkout's `returnUrl` and `cancelUrl` both point. */
export function orderStatusPath(storeSlug: string, orderId: string): string {
  return `${storePath(storeSlug)}/orders/${encodeURIComponent(orderId)}`;
}

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Read the checkout banner from `searchParams`; an unknown error code is ignored, not rendered. */
export function parseCheckoutFlags(searchParams: SearchParams): ParsedCheckoutFlags {
