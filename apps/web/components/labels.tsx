import { Badge, type BadgeProps } from '@veilcommerce/ui';

import { PRE_ALPHA_LABEL } from '@/lib/site';

/**
 * Mandatory status labels (plan section 13: label simulations, never present testnet as real).
 * Text carries the meaning; the loud `testnet` badge variant is only reinforcement.
 */
export function PreAlphaBadge(props: Omit<BadgeProps, 'variant' | 'children'>) {
  return (
    <Badge variant="testnet" data-testid="pre-alpha-badge" {...props}>
      {PRE_ALPHA_LABEL}
    </Badge>
  );
}

export function NotImplementedBadge({
  milestone,
  ...props
}: Omit<BadgeProps, 'variant' | 'children'> & { milestone: string }) {
  return (
    <Badge variant="outline" {...props}>
      not implemented · {milestone}
    </Badge>
  );
}
