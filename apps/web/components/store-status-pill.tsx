import { Badge, type BadgeProps } from '@veilcommerce/ui';

import { storeStatusBadgeVariant, storeStatusLabel } from '@/lib/stores/status';

export interface StoreStatusPillProps extends Omit<BadgeProps, 'variant' | 'children'> {
  /** `draft` | `published` | `archived` from a `StoreDto`; unknown strings render as-is. */
  status: string;
}

/**
 * Store lifecycle pill (M1 design §5.2). `StatusPill` in `@veilcommerce/ui` covers the order /
 * payment / credential / refund machines only, so stores use a `Badge` with the variant map in
 * `lib/stores/status.ts`. The text carries the meaning; the colour is reinforcement.
 */
export function StoreStatusPill({ status, ...props }: StoreStatusPillProps) {
  return (
    <Badge
      variant={storeStatusBadgeVariant(status)}
      data-slot="store-status-pill"
      data-status={status}
      {...props}
    >
      {storeStatusLabel(status)}
    </Badge>
  );
}
