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
