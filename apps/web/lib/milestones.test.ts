import { describe, expect, it } from 'vitest';

import { MILESTONES, MILESTONE_IDS, arrivesIn, getMilestone } from './milestones';

describe('milestones', () => {
  it('lists every plan section 8 milestone exactly once, in order', () => {
    expect(MILESTONES.map((m) => m.id)).toEqual([...MILESTONE_IDS]);
  });

  it('marks only M0 as in progress during M0', () => {
    expect(MILESTONES.filter((m) => m.status === 'in-progress').map((m) => m.id)).toEqual(['M0']);
  });

  it('phrases the placeholder sentence consistently', () => {
    expect(arrivesIn('M1')).toBe('arrives in M1 (multi-tenancy milestone)');
    expect(getMilestone('M5').name).toBe('Midnight privacy');
  });
});
