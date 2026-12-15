import { Badge, type BadgeProps } from '@veilcommerce/ui';

import {
  productAssetStateBadgeVariant,
  productAssetStateLabel,
  productStatusBadgeVariant,
  productStatusLabel,
} from '@/lib/products/status';

export interface ProductStatusPillProps extends Omit<BadgeProps, 'variant' | 'children'> {
  /** `draft` | `published` | `archived` from a `ProductDto`; unknown strings render as-is. */
  status: string;
}

/**
 * Product lifecycle pill (M2 design §8.1). `StatusPill` in `@veilcommerce/ui` covers the order /
 * payment / credential / refund machines only and would not type-check for a product status, so
 * products use a `Badge` with the variant map in `lib/products/status.ts` — the same precedent
 * `components/store-status-pill.tsx` set for stores. The text carries the meaning; the colour is
 * reinforcement.
 */
export function ProductStatusPill({ status, ...props }: ProductStatusPillProps) {
  return (
    <Badge
      variant={productStatusBadgeVariant(status)}
      data-slot="product-status-pill"
      data-status={status}
      {...props}
    >
      {productStatusLabel(status)}
    </Badge>
  );
}

export interface AssetStatePillProps extends Omit<BadgeProps, 'variant' | 'children'> {
  /** `pending` | `verified` | `quarantined` from a `ProductAssetDto`. */
  state: string;
}

/**
 * Verification state of one uploaded file (M2 design §3.3). `verified` is the only state that
 * permits publishing; `quarantined` means the bytes failed verification and the object was
 * deleted. This is byte verification, never malware scanning (ADR-0012 decision 7).
 */
export function AssetStatePill({ state, ...props }: AssetStatePillProps) {
  return (
    <Badge
      variant={productAssetStateBadgeVariant(state)}
      data-slot="asset-state-pill"
      data-state={state}
      {...props}
    >
      {productAssetStateLabel(state)}
    </Badge>
  );
}
