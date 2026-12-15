import { describe, expect, it } from 'vitest';

import {
  MILESTONES,
  MILESTONE_IDS,
  arrivesIn,
  currentMilestone,
  currentMilestoneLabel,
  getMilestone,
} from './milestones';

describe('milestones', () => {
  it('lists every plan section 8 milestone exactly once, in order', () => {
    expect(MILESTONES.map((m) => m.id)).toEqual([...MILESTONE_IDS]);
  });

  it('marks M0 and M1 done and only M2 in progress during M2', () => {
    expect(MILESTONES.filter((m) => m.status === 'done').map((m) => m.id)).toEqual(['M0', 'M1']);
    expect(MILESTONES.filter((m) => m.status === 'in-progress').map((m) => m.id)).toEqual(['M2']);
    expect(MILESTONES.filter((m) => m.status === 'planned').map((m) => m.id)).toEqual([
      'M3',
      'M4',
      'M5',
      'M6',
    ]);
  });

  it('never leaves a gap: every milestone before the one in progress is done', () => {
    // The landing roadmap reads top to bottom, so a `planned` milestone above an `in-progress` one
    // would be a contradiction rather than a cosmetic ordering issue.
    const current = MILESTONES.findIndex((m) => m.status === 'in-progress');
    expect(current).toBeGreaterThanOrEqual(0);
    expect(MILESTONES.slice(0, current).every((m) => m.status === 'done')).toBe(true);
    expect(MILESTONES.slice(current + 1).every((m) => m.status === 'planned')).toBe(true);
  });

  it('derives the landing badge from the table, so it cannot go stale', () => {
    // app/page.tsx renders this string; it used to be the literal "M1 in progress", which stayed on
    // the page for the whole of M2's implementation.
    expect(currentMilestone().id).toBe('M2');
    expect(currentMilestoneLabel()).toBe('M2 in progress');
  });

  it('phrases the placeholder sentence consistently', () => {
    expect(arrivesIn('M1')).toBe('arrives in M1 (multi-tenancy milestone)');
    // M2 copy: the storefront and the asset panel point at M3 and M4, never at M2 itself.
    expect(arrivesIn('M2')).toBe('arrives in M2 (product & storefront milestone)');
    expect(arrivesIn('M3')).toBe('arrives in M3 (checkout milestone)');
    // The /admin placeholder and its Playwright assertion in e2e/smoke.spec.ts.
    expect(arrivesIn('M4')).toBe('arrives in M4 (delivery & operations milestone)');
    expect(getMilestone('M5').name).toBe('Midnight privacy');
  });
});
