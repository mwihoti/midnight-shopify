/**
 * Plan section 8 milestones, used by the landing roadmap and by the placeholder pages so every
 * "not implemented" message points at the milestone that delivers it.
 */

export const MILESTONE_IDS = ['M0', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6'] as const;
export type MilestoneId = (typeof MILESTONE_IDS)[number];

export type MilestoneStatus = 'done' | 'in-progress' | 'planned';

export interface Milestone {
  id: MilestoneId;
  name: string;
  summary: string;
  status: MilestoneStatus;
}

export const MILESTONES: readonly Milestone[] = [
  {
    id: 'M0',
    name: 'Foundation & spikes',
    summary:
      'Repo, env schema, database, CI, design system, Compact hello-world, provider research.',
    status: 'done',
  },
  {
    id: 'M1',
    name: 'Multi-tenancy',
    summary: 'Auth, organizations, stores, slug uniqueness, merchant layout, publishing.',
    status: 'done',
  },
  {
    id: 'M2',
    name: 'Product & storefront',
    summary: 'Product CRUD, private file upload, product pages, cart, exact pricing.',
    status: 'done',
  },
  {
    id: 'M3',
    name: 'Checkout',
    summary: 'Payment adapter interface, labelled fake adapter, USDC sandbox, signed webhooks.',
    status: 'done',
  },
  {
    id: 'M4',
    name: 'Delivery & operations',
    summary: 'Entitlements, outbox worker, magic links, signed downloads, order dashboard.',
    status: 'done',
  },
  {
    id: 'M5',
    name: 'Midnight privacy',
    summary:
      'Issuer, commitments, issue/revoke, claim and the buyer credential panel done, verified on a ' +
      'local devnet; wallet-based proving and a Preview-network deployment still open.',
    status: 'in-progress',
  },
  {
    id: 'M6',
    name: 'Pilot hardening',
    summary: 'Security review, rate limits, backups, observability, docs, demo store.',
    status: 'planned',
  },
];

/**
 * The milestone currently being built. Derived from {@link MILESTONES} rather than written out
 * anywhere, because a hard-coded "M1 in progress" badge on the landing page is exactly the kind of
 * claim that silently goes stale (it did, for the whole of M2's implementation).
 */
export function currentMilestone(): Milestone {
  const current = MILESTONES.find((m) => m.status === 'in-progress');
  if (current !== undefined) return current;
  // No milestone is actively in progress right now: name the last done one rather than
  // inventing a status (true both mid-build, between milestones, and once everything ships).
  const done = MILESTONES.filter((m) => m.status === 'done');
  const last = done[done.length - 1];
  if (last === undefined) throw new Error('No milestone is done or in progress');
  return last;
}

/** Badge copy for the landing roadmap: `M4 complete`, or `M5 in progress` once it starts. */
export function currentMilestoneLabel(): string {
  const current = currentMilestone();
  return `${current.id} ${current.status === 'in-progress' ? 'in progress' : 'complete'}`;
}

export function getMilestone(id: MilestoneId): Milestone {
  const found = MILESTONES.find((m) => m.id === id);
  if (!found) throw new Error(`Unknown milestone ${id}`);
  return found;
}

/** Sentence used verbatim by every placeholder route. */
export function arrivesIn(id: MilestoneId): string {
  const m = getMilestone(id);
  return `arrives in ${m.id} (${m.name.toLowerCase()} milestone)`;
}
