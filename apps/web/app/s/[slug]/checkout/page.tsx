import {
  CART_COOKIE_NAME,
  CHECKOUT_PROVIDER_IDS,
  formatMoney,
  money,
  type PublicStoreDto,
} from '@veilcommerce/shared';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Select,
} from '@veilcommerce/ui';
import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';

import { apiCall } from '@/lib/api/server';
import { readCartCookie } from '@/lib/cart/cookie';
import { loadCartQuote } from '@/lib/cart/quote';
import { cartPath } from '@/lib/cart/routes';
import { CHECKOUT_ERROR_MESSAGES, parseCheckoutFlags } from '@/lib/checkout/routes';
import { storePath } from '@/lib/site';
import { parsePublicSlugParam } from '@/lib/stores/routes';
import { Breadcrumbs } from '@/components/page-header';

import { placeOrderAction } from './actions';

/** The quote depends on the live catalogue and the cookie; nothing here is cached. */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Checkout', robots: { index: false, follow: false } };

interface CheckoutPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** `GET /v1/public/stores/:slug`: the checkout page exists only for a published store. */
const loadPublicStore = cache(async (slug: string): Promise<PublicStoreDto | null> => {
  const result = await apiCall<PublicStoreDto>(`/v1/public/stores/${encodeURIComponent(slug)}`);
  if (result.ok) return result.data;
  if (result.status === 404) return null;
  throw new Error(
    `GET /v1/public/stores/${slug} failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
  );
});

/** Only `fake` is usable end-to-end in this deployment; the rest are listed but will 501/503. */
const PROVIDER_LABELS: Readonly<Record<(typeof CHECKOUT_PROVIDER_IDS)[number], string>> = {
  fake: 'Simulated payment (demo only)',
  'request-network': 'Request Network (USDC)',
  'onchain-watcher': 'Direct on-chain transfer (USDC)',
  hushh: 'Hushh (.night / NIGHT)',
};

/**
 * Buyer checkout (M3 design, docs/M3_DESIGN.md section 6). Reads the SAME `vc_cart` cookie and the
 * SAME server quote the cart page shows (`loadCartQuote`, extracted so the two cannot drift), so
 * the total shown here is computed the identical way the cart page's own total is. `placeOrderAction`
 * re-reads the cookie at submission time and the API reprices from whatever it finds then, exactly
 * like reloading the cart page would - if the buyer's cart changes between this render and clicking
 * "Place order" (another tab, say), the order reflects the cart as submitted, not this render; there
 * is no snapshot pinning the two together, the same as any other checkout that reprices on submit.
 *
 * The `idempotencyKey` is generated ONCE per render, as a hidden field, not inside the server
 * action: a double form submission (a double click, a browser retry) then carries the same key
 * both times, and `POST .../checkout` answers with the same order rather than creating a second
 * one (plan section 6, step 2).
 *
 * An empty cart has nothing to check out, so it redirects to the cart page rather than rendering a
 * form with nothing in it.
 */
export default async function CheckoutPage({ params, searchParams }: CheckoutPageProps) {
  const slug = parsePublicSlugParam((await params).slug);
  if (slug === undefined) notFound();
  const flags = parseCheckoutFlags(await searchParams);

  const store = await loadPublicStore(slug);
  if (store === null) notFound();

  const jar = await cookies();
  const cart = readCartCookie(jar.get(CART_COOKIE_NAME)?.value, slug);
  if (cart.lines.length === 0) redirect(cartPath(slug));

  // The cart page is the place to fix an unpriceable cart (it can remove the offending line); this
  // page only ever checks out a cart it can show a total for, so an unpriceable one redirects there
  // instead of rendering an error state of its own.
  const { quote } = await loadCartQuote(slug, { storeSlug: cart.storeSlug, lines: cart.lines });
  if (quote === null) redirect(cartPath(slug));

  const idempotencyKey = randomUUID();

  return (
    <section className="mx-auto max-w-page space-y-6 px-gutter py-12" data-slot="checkout-page">
      <div className="space-y-2">
        <Breadcrumbs
          items={[
            { href: storePath(slug), label: store.name },
            { href: cartPath(slug), label: 'Cart' },
            { label: 'Checkout' },
          ]}
        />
        <h1 className="text-3xl font-semibold tracking-tight">Checkout</h1>
        <p className="text-sm text-muted-foreground">
          One last step: tell us where to send your download link and pick how to pay.
        </p>
      </div>

      {flags.error === undefined ? null : (
        <Alert variant="destructive" data-testid="checkout-banner-error">
          <AlertTitle>The order could not be placed</AlertTitle>
          <AlertDescription>{CHECKOUT_ERROR_MESSAGES[flags.error]}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_1.1fr] lg:items-start">
        <Card data-slot="checkout-summary" className="lg:sticky lg:top-24">
          <CardHeader>
            <CardTitle as="h2" className="text-lg">
              Order summary
            </CardTitle>
            <CardDescription>
              {quote.itemCount === 1 ? '1 item' : `${quote.itemCount} items`} from {store.name}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="mb-4 divide-y divide-border text-sm" data-slot="checkout-lines">
              {quote.lines.map((line) => (
                <li key={line.productSlug} className="flex items-start justify-between gap-3 py-2">
                  <span className="min-w-0 break-words">
                    {line.title}
                    {line.quantity > 1 ? ` × ${line.quantity}` : ''}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {formatMoney(money(line.lineTotalMinor, quote.currency))}
                  </span>
                </li>
              ))}
            </ul>
            <dl className="space-y-2 text-sm" data-slot="checkout-totals">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Subtotal</dt>
                <dd className="tabular-nums" data-testid="checkout-subtotal">
                  {formatMoney(money(quote.subtotalMinor, quote.currency))}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Adjustments</dt>
                <dd className="tabular-nums" data-testid="checkout-adjustments">
                  {formatMoney(money(quote.adjustmentsMinor, quote.currency))}
                </dd>
              </div>
              <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
                <dt>Total</dt>
                <dd className="tabular-nums" data-testid="checkout-total">
                  {formatMoney(money(quote.totalMinor, quote.currency))}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <Card data-slot="checkout-form-card">
          <CardHeader>
            <CardTitle as="h2" className="text-lg">
              Email and payment
            </CardTitle>
            <CardDescription>
              We&apos;ll email your receipt and download link, and show the same link on the order
              page. Only &ldquo;Simulated payment&rdquo; works in this demo today.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form action={placeOrderAction} className="space-y-4" data-slot="checkout-form">
              <input type="hidden" name="storeSlug" value={slug} />
              <input type="hidden" name="idempotencyKey" value={idempotencyKey} />

              <div className="space-y-2">
                <Label htmlFor="checkout-email">Email</Label>
                <Input
                  id="checkout-email"
                  name="customerEmail"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="you@example.com"
                  data-testid="checkout-email"
                />
                <p className="text-xs text-muted-foreground">
                  We use this only for your receipt and download link. You&apos;ll get an order page
                  link you can bookmark or reopen from the email.
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="checkout-provider">Payment method</Label>
                <Select
                  id="checkout-provider"
                  name="provider"
                  defaultValue="fake"
                  data-testid="checkout-provider"
                >
                  {CHECKOUT_PROVIDER_IDS.map((id) => (
                    <option key={id} value={id}>
                      {PROVIDER_LABELS[id]}
                    </option>
                  ))}
                </Select>
              </div>

              <Button type="submit" data-testid="checkout-submit">
                Place order
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
