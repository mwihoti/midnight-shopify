'use server';

/**
 * Checkout server action (M3 design, docs/M3_DESIGN.md section 6): `POST .../checkout` is called
 * in-process, exactly like every other `apiCall` from `apps/web`, and the same request that creates
 * the order also returns it — there is no separate hosted-redirect round trip for any provider
 * `apps/web` can select today (`PROVIDER_LABELS` in `./page.tsx`), so this action redirects the
 * buyer straight to {@link orderStatusPath} itself once it has the created `order.id`, rather than
 * relying on `returnUrl` ever being followed.
 *
 * Nothing here trusts the form for the cart: the lines come from `vc_cart` via `readCartCookie`,
 * never from a hidden field, matching `cart/actions.ts`'s own rule. The `idempotencyKey` IS read
 * from a hidden field, deliberately — it was generated once when the page rendered precisely so a
 * double submit of this same form carries the same key both times.
 *
 * `checkoutBodySchema` requires absolute `returnUrl` / `cancelUrl`. No adapter in this milestone
 * actually redirects a browser through them (none sets `checkoutUrl`; `fake` only ever returns
 * `payInstructions`), so they are filled with the storefront root and the cart page — plumbing for
 * a future hosted-checkout provider, not a path this build ever follows itself.
 */
import { CART_COOKIE_NAME, type CheckoutResultDto } from '@veilcommerce/shared';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { apiCall } from '@/lib/api/server';
import { cartCookieAttributes, readCartCookie } from '@/lib/cart/cookie';
import { cartPath } from '@/lib/cart/routes';
import { checkoutErrorForStatus, checkoutPath, orderStatusPath } from '@/lib/checkout/routes';
import { formString } from '@/lib/forms';
import { getPublicEnv } from '@/lib/public-env';
import { storePath } from '@/lib/site';
import { parsePublicSlugParam } from '@/lib/stores/routes';

/** `https://app.example<path>`, trimming a trailing slash on the base the same way `publicStoreUrl` does. */
function absoluteUrl(appBaseUrl: string, path: string): string {
  return `${appBaseUrl.replace(/\/+$/, '')}${path}`;
}

/**
 * Place the order for the cart currently in the `vc_cart` cookie.
 *
 * `redirect()` throws, so every call below is the end of the path it is on. A store slug that
 * cannot be a slug at all gets the landing page rather than a checkout page for a store that
 * cannot exist; an empty cart (another tab emptied it, say) is sent back to the cart page rather
 * than being posted to an endpoint that would refuse it.
 */
export async function placeOrderAction(formData: FormData): Promise<void> {
  const storeSlug = parsePublicSlugParam(formString(formData, 'storeSlug'));
  if (storeSlug === undefined) redirect('/');

  const jar = await cookies();
  const cart = readCartCookie(jar.get(CART_COOKIE_NAME)?.value, storeSlug);
  if (cart.lines.length === 0) redirect(cartPath(storeSlug));

  const appBaseUrl = getPublicEnv().NEXT_PUBLIC_APP_BASE_URL;
  const path = `/v1/public/stores/${encodeURIComponent(storeSlug)}/checkout`;
  const result = await apiCall<CheckoutResultDto>(path, {
    method: 'POST',
    body: {
      storeSlug: cart.storeSlug,
      lines: cart.lines,
      customerEmail: formString(formData, 'customerEmail'),
      idempotencyKey: formString(formData, 'idempotencyKey'),
      provider: formString(formData, 'provider'),
      returnUrl: absoluteUrl(appBaseUrl, storePath(storeSlug)),
      cancelUrl: absoluteUrl(appBaseUrl, cartPath(storeSlug)),
    },
    headers: { 'sec-fetch-site': 'same-origin' },
  });

  if (!result.ok) {
    redirect(
      checkoutPath(storeSlug, {
        error: checkoutErrorForStatus(result.status, result.error.code),
      }),
    );
  }

  // The order is placed: the cart it was built from is spent, so it is cleared exactly like
  // `mutateCart`'s own empty-cart branch.
  jar.delete(cartCookieAttributes(appBaseUrl).name);

  redirect(orderStatusPath(storeSlug, result.data.order.id));
}
