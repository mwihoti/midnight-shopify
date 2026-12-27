/**
 * Plan section 12 pricing HYPOTHESIS. This is marketing copy for the /pricing page only.
 *
 * There is deliberately no billing code, no plan table in the database and no checkout for
 * subscriptions: the plan says "do not implement billing before testing demand". Every tier is
 * tagged `status: 'hypothesis'` and rendered with that label.
 */

export type PricingStatus = 'hypothesis';

export interface PricingTier {
  id: 'free' | 'growth' | 'business';
  name: string;
  /** Monthly subscription in whole USD, or null for no subscription. */
  monthlyUsd: number | null;
  /** Transaction fee wording. The rate is NOT decided; keep it honest. */
  transactionFee: string;
  audience: string;
  includes: readonly string[];
  status: PricingStatus;
}

export const PRICING_STATUS_LABEL = 'Pricing hypothesis · not implemented · subject to change';

export const PRICING_TIERS: readonly PricingTier[] = [
  {
    id: 'free',
    name: 'Free',
    monthlyUsd: null,
    transactionFee: 'Per-transaction fee (rate not yet decided)',
    audience: 'For trying your first product with real buyers.',
    includes: [
      'One storefront at /s/your-shop',
      'Unlimited products with secure delivery',
      'Checkout through your own payment account',
      'Optional Midnight testnet receipt for buyers',
    ],
    status: 'hypothesis',
  },
  {
    id: 'growth',
    name: 'Growth',
    monthlyUsd: 9,
    transactionFee: 'Reduced per-transaction fee (rate not yet decided)',
    audience: 'For sellers with a few shops or a growing catalogue.',
    includes: [
      'Everything in Free',
      'More than one storefront',
      'Branding and colour options',
      'Order history and basic analytics',
    ],
    status: 'hypothesis',
  },
  {
    id: 'business',
    name: 'Business',
    monthlyUsd: 29,
    transactionFee: 'Lowest per-transaction fee (rate not yet decided)',
    audience: 'For teams running several shops together.',
    includes: [
      'Everything in Growth',
      'Team memberships and roles',
      'Priority support',
      'Custom domains (planned)',
    ],
    status: 'hypothesis',
  },
];

export function formatMonthlyPrice(tier: Pick<PricingTier, 'monthlyUsd'>): string {
  return tier.monthlyUsd === null ? '$0' : `$${tier.monthlyUsd}`;
}
