/**
 * Cart route helpers and the one-shot query flags the cart page renders as banners, mirroring
 * `lib/stores/routes.ts` (M2 design §8.1: there is no `revalidatePath` anywhere in `apps/web`, so
 * every outcome travels in the redirect URL of the server action that produced it).
 *
 * Pure; unit tested in `routes.test.ts`. Keep it free of `next/*` imports so a `'use server'`
 * module and a server component can both import it.
 */
import { MAX_CART_LINES, MAX_LINE_QUANTITY } from '@veilcommerce/shared';

import { storePath } from '../site';
import type { CartMutationFailure } from './cookie';

/**
 * Why a cart write failed, as carried in `?error=<code>`. The first five are exactly
 * `CartMutationFailure` from the codec, so an action can forward a refusal unchanged;
 * `unavailable` is the catch-all for a cart that the codec itself declared unserialisable.
 */
export type CartErrorCode =
  | 'invalid_product'
  | 'invalid_quantity'
  | 'line_limit'
  | 'quantity_limit'
  | 'too_large'
  | 'unavailable';

/**
 * Compile-time proof that every refusal the codec can return is also a flag code with a message in
 * {@link CART_ERROR_MESSAGES}: the actions forward `result.reason` straight into `cartPath`, so if
 * the codec grows a reason this alias stops being `true` and `pnpm typecheck` says so.
 */
type Assert<T extends true> = T;
export type CartFailureIsErrorCode = Assert<
  CartMutationFailure extends CartErrorCode ? true : false
>;

export interface CartFlags {
  added?: boolean | undefined;
  updated?: boolean | undefined;
  removed?: boolean | undefined;
  error?: CartErrorCode | undefined;
}

export interface ParsedCartFlags {
  added: boolean;
  updated: boolean;
  removed: boolean;
  error: CartErrorCode | undefined;
}

const CART_ERROR_CODES: ReadonlySet<string> = new Set<CartErrorCode>([
  'invalid_product',
  'invalid_quantity',
  'line_limit',
  'quantity_limit',
  'too_large',
  'unavailable',
]);

/**
 * Readable text for every refusal, shown in an `Alert`. A buyer who hits a cap must read a
 * sentence; nothing here throws into an error boundary (M2 design §8.3).
 */
export const CART_ERROR_MESSAGES: Readonly<Record<CartErrorCode, string>> = {
  invalid_product: 'That product could not be added to this cart.',
  invalid_quantity: `Enter a whole quantity between 1 and ${MAX_LINE_QUANTITY.toLocaleString('en-GB')}.`,
  line_limit: `A cart holds at most ${MAX_CART_LINES} different products. Remove something first.`,
  quantity_limit: `A single product is limited to ${MAX_LINE_QUANTITY.toLocaleString('en-GB')} per cart.`,
  too_large:
    'This cart no longer fits in the browser cookie that stores it. Remove a line and try again.',
  unavailable: 'The cart could not be updated. Try again shortly.',
};

/** `/s/<slug>/cart` with optional one-shot flags. */
export function cartPath(storeSlug: string, flags: CartFlags = {}): string {
  const query = new URLSearchParams();
  if (flags.added) query.set('added', '1');
  if (flags.updated) query.set('updated', '1');
  if (flags.removed) query.set('removed', '1');
  if (flags.error !== undefined) query.set('error', flags.error);
  const encoded = query.toString();
  return `${storePath(storeSlug)}/cart${encoded === '' ? '' : `?${encoded}`}`;
}

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Read the cart banners from `searchParams`; an unknown error code is ignored, not rendered. */
export function parseCartFlags(searchParams: SearchParams): ParsedCartFlags {
  const error = first(searchParams['error']);
  return {
    added: first(searchParams['added']) === '1',
    updated: first(searchParams['updated']) === '1',
    removed: first(searchParams['removed']) === '1',
    error:
      error !== undefined && CART_ERROR_CODES.has(error) ? (error as CartErrorCode) : undefined,
  };
}
