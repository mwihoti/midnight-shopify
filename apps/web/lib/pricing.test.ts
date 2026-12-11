import { describe, expect, it } from 'vitest';

import { PRICING_STATUS_LABEL, PRICING_TIERS, formatMonthlyPrice } from './pricing';

describe('pricing hypothesis', () => {
  it('matches plan section 12: free + fee, $9 growth, $29 business', () => {
    expect(PRICING_TIERS.map((t) => [t.id, t.monthlyUsd])).toEqual([
      ['free', null],
      ['growth', 9],
      ['business', 29],
    ]);
  });

  it('labels every tier as a hypothesis', () => {
    expect(PRICING_TIERS.every((t) => t.status === 'hypothesis')).toBe(true);
    expect(PRICING_STATUS_LABEL).toMatch(/hypothesis/i);
    expect(PRICING_STATUS_LABEL).toMatch(/not implemented/i);
  });

  it('never promises a fee rate that has not been decided', () => {
    for (const tier of PRICING_TIERS) {
      expect(tier.transactionFee).toMatch(/not yet decided/);
      expect(tier.transactionFee).not.toMatch(/\d+(\.\d+)?\s?%/);
    }
  });

  it('formats prices', () => {
    expect(formatMonthlyPrice({ monthlyUsd: null })).toBe('$0');
    expect(formatMonthlyPrice({ monthlyUsd: 29 })).toBe('$29');
  });
});
