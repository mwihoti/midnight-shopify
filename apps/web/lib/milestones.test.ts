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

  it('marks M0 through M4 done, M5 in progress and M6 not yet started', () => {
    expect(MILESTONES.filter((m) => m.status === 'done').map((m) => m.id)).toEqual([
      'M0',
      'M1',
      'M2',
      'M3',
      'M4',
    ]);
    expect(MILESTONES.filter((m) => m.status === 'in-progress').map((m) => m.id)).toEqual(['M5']);
    expect(MILESTONES.filter((m) => m.status === 'planned').map((m) => m.id)).toEqual(['M6']);
  });

  it('never leaves a gap: done, then at most one in-progress, then planned', () => {
    // The landing roadmap reads top to bottom, so a `planned` milestone above an `in-progress` one,
    // or above a `done` one, would be a contradiction rather than a cosmetic ordering issue.
    const statuses = MILESTONES.map((m) => m.status);
    const firstInProgress = statuses.indexOf('in-progress');
    const firstPlanned = statuses.indexOf('planned');
    expect(firstPlanned).toBeGreaterThanOrEqual(0);
    expect(firstInProgress === -1 || firstInProgress < firstPlanned).toBe(true);
    expect(
      statuses
        .slice(0, firstInProgress === -1 ? firstPlanned : firstInProgress)
        .every((s) => s === 'done'),
    ).toBe(true);
    expect(statuses.filter((s) => s === 'in-progress').length).toBeLessThanOrEqual(1);
    expect(statuses.slice(firstPlanned).every((s) => s === 'planned')).toBe(true);
  });

  it('derives the landing badge from the table, so it cannot go stale', () => {
    // app/page.tsx renders this string; it used to be the literal "M1 in progress", which stayed on
    // the page for the whole of M2's implementation, and later the table itself (not a literal) went
    // stale and kept reporting "M2 in progress" straight through M3 and M4.
    expect(currentMilestone().id).toBe('M5');
    expect(currentMilestoneLabel()).toBe('M5 in progress');
  });

  it('phrases the placeholder sentence consistently', () => {
    expect(arrivesIn('M1')).toBe('arrives in M1 (multi-tenancy milestone)');
    expect(arrivesIn('M2')).toBe('arrives in M2 (product & storefront milestone)');
    expect(arrivesIn('M3')).toBe('arrives in M3 (checkout milestone)');
    expect(arrivesIn('M4')).toBe('arrives in M4 (delivery & operations milestone)');
    // The /admin placeholder and its Playwright assertion in e2e/smoke.spec.ts: the plan never ties
    // the platform support view to a milestone row, and M4 shipped without building it, so it now
    // points at M6 (pilot hardening) rather than the M4 label it carried before M4 was done.
    expect(arrivesIn('M6')).toBe('arrives in M6 (pilot hardening milestone)');
    expect(getMilestone('M5').name).toBe('Midnight privacy');
  });
});
