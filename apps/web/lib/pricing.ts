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
    audience: 'Creators testing a first digital product.',
    includes: [
      'One store with path-based URL',
      'Digital products and secure delivery',
      'Merchant-direct crypto payments via your provider account',
      'Midnight testnet purchase entitlements (optional for buyers)',
    ],
    status: 'hypothesis',
  },
  {
    id: 'growth',
    name: 'Growth',
    monthlyUsd: 9,
    transactionFee: 'Reduced per-transaction fee (rate not yet decided)',
    audience: 'Independent developers and small catalogues.',
    includes: [
      'Everything in Free',
      'Multiple stores',
      'Branding options',
      'Basic order analytics',
    ],
    status: 'hypothesis',
  },
  {
    id: 'business',
    name: 'Business',
    monthlyUsd: 29,
    transactionFee: 'Lowest per-transaction fee (rate not yet decided)',
    audience: 'Web3 merchants running several stores.',
    includes: [
      'Everything in Growth',
      'Team memberships',
      'Priority support',
      'Custom domains (planned, P1)',
    ],
    status: 'hypothesis',
  },
];

export function formatMonthlyPrice(tier: Pick<PricingTier, 'monthlyUsd'>): string {
  return tier.monthlyUsd === null ? '$0' : `$${tier.monthlyUsd}`;
}
