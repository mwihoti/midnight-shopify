import type { ProductDto } from '@veilcommerce/shared';
import { Button } from '@veilcommerce/ui';

import {
  archiveProductAction,
  publishProductAction,
  restoreProductAction,
  unpublishProductAction,
} from '@/app/dashboard/[storeId]/products/[productId]/actions';
import { type ProductStatusAction, productStatusActions } from '@/lib/products/status';

const ACTIONS = {
  publish: publishProductAction,
  unpublish: unpublishProductAction,
  archive: archiveProductAction,
  restore: restoreProductAction,
} satisfies Record<ProductStatusAction['id'], (formData: FormData) => Promise<void>>;

export interface ProductStatusActionsProps {
  storeId: string;
  product: Pick<ProductDto, 'id' | 'status'>;
}

/**
 * Publish / Unpublish / Archive / Restore buttons (M2 design §8.1), following
 * `components/store-status-actions.tsx`: one plain `<form>` per action posting `{ status }` through
 * its own server action, with the confirmation text printed next to the button (no dialog, no
 * inline script). Server component; the outcome comes back as a query flag on the edit page.
 *
 * Publishing has a precondition the buttons cannot express — the product needs at least one
 * `verified` file — so the API may answer `422`; that becomes the `needs_asset` banner, never an
 * unhandled throw. Only rendered for owners and admins (the API answers 403 to members).
 */
export function ProductStatusActions({ storeId, product }: ProductStatusActionsProps) {
  return (
    <ul className="grid gap-4" data-slot="product-status-actions">
      {productStatusActions(product.status).map((action) => (
        <li
          key={action.id}
          className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6"
        >
          <p className="text-sm text-muted-foreground sm:max-w-prose">{action.confirmation}</p>
          <form action={ACTIONS[action.id]} data-slot={`product-${action.id}-form`}>
            <input type="hidden" name="storeId" value={storeId} />
            <input type="hidden" name="productId" value={product.id} />
            <Button type="submit" variant={action.tone} size="sm" className="shrink-0">
              {action.label}
            </Button>
          </form>
        </li>
      ))}
    </ul>
  );
}
