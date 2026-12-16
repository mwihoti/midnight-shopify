import {
  type CartLine,
  type CartQuoteDto,
  formatMoney,
  MAX_LINE_QUANTITY,
  money,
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
  Separator,
} from '@veilcommerce/ui';
import Link from 'next/link';

import { removeCartLineAction, updateCartLineAction } from '@/app/s/[slug]/cart/actions';
import { checkoutPath } from '@/lib/checkout/routes';
import { storePath } from '@/lib/site';

export interface StorefrontCartProps {
  /** Store slug from the URL, already validated by `parsePublicSlugParam`. */
  storeSlug: string;
  /**
   * `POST /v1/public/stores/:slug/cart/quote`: the server's own totals. `null` when the quote could
   * not be produced, in which case {@link StorefrontCartProps.lines} is what the cookie held so the
   * buyer can still remove the line that broke it.
   */
  quote: CartQuoteDto | null;
  /** Cookie lines, used only as the fallback when `quote` is `null`. */
  lines: readonly CartLine[];
  /** Readable reason the quote failed; rendered as a destructive alert. */
  quoteError?: string | undefined;
}

/**
 * The cart body on `/s/[slug]/cart` (M2 design §8.3).
 *
 * **Every amount on this page comes from the server.** The cookie holds slugs and quantities only;
 * the titles, unit prices, line totals, subtotal and total are the quote endpoint's own numbers,
 * recomputed from the current product rows with `computeCartTotal`. Nothing is multiplied or summed
 * here, so a tampered cookie cannot move a price.
 *
 * Quantity edit and remove are plain `<form>` posts to server actions, because the cart is a cookie
 * and a cookie cannot be set while a page renders. Two forms per row, side by side, because a form
 * cannot be nested in another.
 *
 * "Checkout" links to `/s/[slug]/checkout` (M3), disabled only while the cart cannot be priced
 * (`quote === null`): a cart the server refuses to cost cannot be checked out either, and the
 * checkout page would have nothing to show.
 */
/** One rendered row. `null` prices mean "the server would not price this cart". */
interface CartRow {
  productSlug: string;
  title: string;
  quantity: number;
  unitPrice: string | null;
  lineTotal: string | null;
}

export function StorefrontCart({ storeSlug, quote, lines, quoteError }: StorefrontCartProps) {
  const rows: readonly CartRow[] =
    quote === null
      ? lines.map((line) => ({
          productSlug: line.productSlug,
          title: line.productSlug,
          quantity: line.quantity,
          unitPrice: null,
          lineTotal: null,
        }))
      : quote.lines.map((line) => ({
          productSlug: line.productSlug,
          title: line.title,
          quantity: line.quantity,
          unitPrice: formatMoney(money(line.unitPriceMinor, quote.currency)),
          lineTotal: formatMoney(money(line.lineTotalMinor, quote.currency)),
        }));

  return (
    <div className="space-y-6" data-slot="storefront-cart">
      {quoteError === undefined ? null : (
        <Alert variant="destructive" data-testid="cart-quote-error">
          <AlertTitle>This cart cannot be priced</AlertTitle>
          <AlertDescription>{quoteError}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle as="h2" className="text-lg">
            {rows.length === 1 ? '1 product' : `${rows.length} products`}
          </CardTitle>
          <CardDescription>
            Prices and totals are computed by the server each time this page loads, from the
            merchant&rsquo;s current catalogue.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ul className="divide-y divide-border" data-slot="cart-lines">
            {rows.map((row) => (
              <li
                key={row.productSlug}
                className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                data-testid="cart-line"
                data-product-slug={row.productSlug}
              >
                <div className="min-w-0 space-y-1">
                  <p className="font-medium break-words" data-testid="cart-line-title">
                    {row.title}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {row.unitPrice === null ? 'Unit price unavailable' : `${row.unitPrice} each`}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <form
                    action={updateCartLineAction}
                    className="flex items-end gap-2"
                    data-slot="cart-update-form"
                  >
                    <input type="hidden" name="storeSlug" value={storeSlug} />
                    <input type="hidden" name="productSlug" value={row.productSlug} />
                    <Label htmlFor={`cart-quantity-${row.productSlug}`} className="sr-only">
                      Quantity for {row.title}
                    </Label>
                    <Input
                      id={`cart-quantity-${row.productSlug}`}
                      name="quantity"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={MAX_LINE_QUANTITY}
                      step={1}
                      defaultValue={row.quantity}
                      className="w-20"
                    />
                    <Button type="submit" variant="outline" size="sm">
                      Update
                    </Button>
                  </form>
                  <form action={removeCartLineAction} data-slot="cart-remove-form">
                    <input type="hidden" name="storeSlug" value={storeSlug} />
                    <input type="hidden" name="productSlug" value={row.productSlug} />
                    <Button type="submit" variant="ghost" size="sm">
                      Remove
                    </Button>
                  </form>
                  <p
                    className="w-28 text-right font-medium tabular-nums"
                    data-testid="cart-line-total"
                  >
                    {row.lineTotal ?? '—'}
                  </p>
                </div>
              </li>
            ))}
          </ul>

          <Separator />

          {quote === null ? (
            <p className="text-sm text-muted-foreground" data-testid="cart-total-unavailable">
              No total: remove the product the server refused and the cart will be priced again.
            </p>
          ) : (
            <dl className="space-y-2 text-sm" data-slot="cart-totals">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Items</dt>
                <dd className="tabular-nums" data-testid="cart-item-count">
                  {quote.itemCount}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Subtotal</dt>
                <dd className="tabular-nums" data-testid="cart-subtotal">
                  {formatMoney(money(quote.subtotalMinor, quote.currency))}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Adjustments</dt>
                <dd className="tabular-nums" data-testid="cart-adjustments">
                  {formatMoney(money(quote.adjustmentsMinor, quote.currency))}
                </dd>
              </div>
              <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
                <dt>Total</dt>
                <dd className="tabular-nums" data-testid="cart-total">
                  {formatMoney(money(quote.totalMinor, quote.currency))}
                </dd>
              </div>
            </dl>
          )}
        </CardContent>
      </Card>

      <Card data-slot="cart-checkout">
        <CardHeader>
          <CardTitle as="h2" className="text-lg">
            Checkout
          </CardTitle>
          <CardDescription>
            You will enter your email and choose a payment method on the next page. Payment settles
            with the merchant&rsquo;s own provider.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Button asChild data-testid="checkout-button">
            <Link
              href={checkoutPath(storeSlug)}
              aria-disabled={quote === null}
              tabIndex={quote === null ? -1 : undefined}
            >
              Checkout
            </Link>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link href={storePath(storeSlug)}>Continue shopping</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * An empty cart. An exported component, not inline JSX, following `StoreListEmpty` (design §8.1).
 */
export function StorefrontCartEmpty({ storeSlug }: { storeSlug: string }) {
  return (
    <Card data-slot="storefront-cart-empty" data-testid="cart-empty">
      <CardHeader>
        <CardTitle as="h2">Your cart is empty</CardTitle>
        <CardDescription>
          The cart lives in a cookie in this browser and holds one store at a time.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild>
          <Link href={storePath(storeSlug)}>Browse the catalogue</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
