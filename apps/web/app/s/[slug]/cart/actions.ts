'use server';

/**
 * Cart server actions (M2 design §8.3): add, update quantity, remove.
 *
 * These are server actions and not client code for one hard reason — **a cookie cannot be set while
 * a page renders**. Next refuses `cookies().set` during server-component rendering, so every write
 * to `vc_cart` happens here, in an action invoked by a plain `<form action={…}>` post that works
 * with no JavaScript, and the outcome travels back in the redirect's query flags (`?added=1`,
 * `?updated=1`, `?removed=1`, `?error=<code>`). There is no `revalidatePath` anywhere in
 * `apps/web`: the cart page is dynamic, so the redirect alone is enough.
 *
 * Nothing here trusts the cookie or the form. The slug is re-validated with `parsePublicSlugParam`,
 * the quantity with `parseQuantityInput`, the product slug and every cap by the codec in
 * `lib/cart/cookie.ts`, which refuses to serialise anything `cartCookieSchema` would reject — so
 * the cookie this writes is always a cookie `POST /v1/public/stores/:slug/cart/quote` will accept.
 * In particular `addToCartAction` MERGES quantities: a duplicate product line is invalid in both
 * the schema and `computeCartTotal`, so merging is the UI's job (M2 design §7.4).
 *
 * No price, id or total is ever written: the cart holds slugs and quantities, and the totals the
 * buyer sees come from the server's own quote.
 *
 * A `'use server'` module may export only async functions, so the messages and the shared body of
 * the three actions stay module-private.
 */
import { CART_COOKIE_NAME } from '@veilcommerce/shared';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import {
  addCartLine,
  cartCookieAttributes,
  encodeCartCookie,
  parseQuantityInput,
  readCartCookie,
  removeCartLine,
  setCartLineQuantity,
  type CartMutationResult,
} from '@/lib/cart/cookie';
import { type CartFlags, cartPath } from '@/lib/cart/routes';
import { formString } from '@/lib/forms';
import { getPublicEnv } from '@/lib/public-env';
import { parsePublicSlugParam } from '@/lib/stores/routes';

// Not exported: a 'use server' module may only export async functions.
const DEFAULT_QUANTITY = 1;

type CartOutcome = 'added' | 'updated' | 'removed';

const OUTCOME_FLAGS: Readonly<Record<CartOutcome, CartFlags>> = {
  added: { added: true },
  updated: { updated: true },
  removed: { removed: true },
};

/**
 * Apply one mutation and write the cookie back, or redirect with the refusal.
 *
 * `redirect()` throws, so each call below is the end of the path it is on: there is no `return`
 * after one and no try/catch around one (either would swallow the control-flow error Next relies
 * on). A store slug that cannot be a slug at all gets the landing page rather than a cart page for
 * a store that cannot exist.
 */
async function mutateCart(
  formData: FormData,
  outcome: CartOutcome,
  apply: (storeSlug: string, cookieValue: string | undefined) => CartMutationResult,
): Promise<void> {
  const storeSlug = parsePublicSlugParam(formString(formData, 'storeSlug'));
  if (storeSlug === undefined) redirect('/');

  const jar = await cookies();
  const result = apply(storeSlug, jar.get(CART_COOKIE_NAME)?.value);
  if (!result.ok) redirect(cartPath(storeSlug, { error: result.reason }));

  const encoded = encodeCartCookie(result.cart);
  if (!encoded.ok) {
    // `too_large` is the 4 KB ceiling; `invalid` means the codec built something the shared schema
    // refuses, which would be a bug here rather than a buyer's doing.
    redirect(
      cartPath(storeSlug, { error: encoded.reason === 'too_large' ? 'too_large' : 'unavailable' }),
    );
  }

  const attributes = cartCookieAttributes(getPublicEnv().NEXT_PUBLIC_APP_BASE_URL);
  if (result.cart.lines.length === 0) {
    // An empty cart is a valid cookie, but keeping one for thirty days after the buyer emptied the
    // cart is pointless state; the page reads an absent cookie as an empty cart anyway.
    jar.delete(attributes.name);
  } else {
    jar.set({ ...attributes, value: encoded.value });
  }

  redirect(cartPath(storeSlug, OUTCOME_FLAGS[outcome]));
}

/**
 * `POST` from the product page's "Add to cart". Quantity defaults to 1 when the field is absent;
 * anything that is not a whole number in range is refused with a readable message rather than
 * rounded.
 */
export async function addToCartAction(formData: FormData): Promise<void> {
  const productSlug = formString(formData, 'productSlug');
  const raw = formString(formData, 'quantity');
  const quantity = raw === '' ? DEFAULT_QUANTITY : parseQuantityInput(raw);

  await mutateCart(formData, 'added', (storeSlug, cookieValue) => {
    if (quantity === undefined) return { ok: false, reason: 'invalid_quantity' };
    return addCartLine(readCartCookie(cookieValue, storeSlug), productSlug, quantity);
  });
}

/** `POST` from a cart row: set that line to an exact quantity. */
export async function updateCartLineAction(formData: FormData): Promise<void> {
  const productSlug = formString(formData, 'productSlug');
  const quantity = parseQuantityInput(formString(formData, 'quantity'));

  await mutateCart(formData, 'updated', (storeSlug, cookieValue) => {
    if (quantity === undefined) return { ok: false, reason: 'invalid_quantity' };
    return setCartLineQuantity(readCartCookie(cookieValue, storeSlug), productSlug, quantity);
  });
}

/** `POST` from a cart row: drop the line. Removing an absent line is success, not an error. */
export async function removeCartLineAction(formData: FormData): Promise<void> {
  const productSlug = formString(formData, 'productSlug');

  await mutateCart(formData, 'removed', (storeSlug, cookieValue) => ({
    ok: true,
    cart: removeCartLine(readCartCookie(cookieValue, storeSlug), productSlug),
  }));
}
