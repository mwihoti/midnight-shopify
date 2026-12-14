import { describe, expect, it } from 'vitest';

import { MILESTONES, MILESTONE_IDS, arrivesIn, getMilestone } from './milestones';

describe('milestones', () => {
  it('lists every plan section 8 milestone exactly once, in order', () => {
    expect(MILESTONES.map((m) => m.id)).toEqual([...MILESTONE_IDS]);
  });

  it('marks M0 done and only M1 in progress during M1', () => {
    expect(MILESTONES.filter((m) => m.status === 'done').map((m) => m.id)).toEqual(['M0']);
    expect(MILESTONES.filter((m) => m.status === 'in-progress').map((m) => m.id)).toEqual(['M1']);
    expect(MILESTONES.filter((m) => m.status === 'planned').map((m) => m.id)).toEqual([
      'M2',
      'M3',
      'M4',
      'M5',
      'M6',
    ]);
  });

  it('phrases the placeholder sentence consistently', () => {
    expect(arrivesIn('M1')).toBe('arrives in M1 (multi-tenancy milestone)');
    // The /admin placeholder and its Playwright assertion in e2e/smoke.spec.ts.
    expect(arrivesIn('M4')).toBe('arrives in M4 (delivery & operations milestone)');
    expect(getMilestone('M5').name).toBe('Midnight privacy');
  });
});
