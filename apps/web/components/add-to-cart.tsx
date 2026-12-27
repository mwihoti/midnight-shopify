import { MAX_LINE_QUANTITY } from '@veilcommerce/shared';
import { Button, Input, Label } from '@veilcommerce/ui';

import { addToCartAction } from '@/app/s/[slug]/cart/actions';

export interface AddToCartProps {
  /** Store slug from the URL, already validated by `parsePublicSlugParam`. */
  storeSlug: string;
  /** Product slug from the URL; the server resolves it to a published row when it quotes. */
  productSlug: string;
}

/**
 * "Add to cart" on the public product page (M2 design §8.3). A plain `<form>` posting to a server
 * action, because the cart lives in a cookie and **a cookie cannot be set while a page renders** —
 * and because a plain form post works with no JavaScript and needs no inline script (CSP).
 *
 * Server component. The hidden fields carry nothing but the two slugs; the price is never in the
 * form, and the quantity is re-validated in the action rather than trusted from `max`.
 */
export function AddToCart({ storeSlug, productSlug }: AddToCartProps) {
  return (
    <form
      action={addToCartAction}
      data-slot="add-to-cart"
      className="flex flex-wrap items-end gap-3"
    >
      <input type="hidden" name="storeSlug" value={storeSlug} />
      <input type="hidden" name="productSlug" value={productSlug} />
      <div className="grid gap-1.5">
        <Label htmlFor="product-quantity" className="text-muted-foreground">
          Quantity
        </Label>
        <Input
          id="product-quantity"
          name="quantity"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_LINE_QUANTITY}
          step={1}
          defaultValue={1}
          className="w-28"
        />
      </div>
      <Button type="submit" className="flex-1 sm:flex-none">
        Add to cart
      </Button>
    </form>
  );
}
