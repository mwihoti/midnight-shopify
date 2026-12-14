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
    status: 'in-progress',
  },
  {
    id: 'M2',
    name: 'Product & storefront',
    summary: 'Product CRUD, private file upload, product pages, cart, exact pricing.',
    status: 'planned',
  },
  {
    id: 'M3',
    name: 'Checkout',
    summary: 'Payment adapter interface, labelled fake adapter, USDC sandbox, signed webhooks.',
    status: 'planned',
  },
  {
    id: 'M4',
    name: 'Delivery & operations',
    summary: 'Entitlements, outbox worker, magic links, signed downloads, order dashboard.',
    status: 'planned',
  },
  {
    id: 'M5',
    name: 'Midnight privacy',
    summary:
      'Issuer authorization, commitments, wallet connection, claim, prove, revoke (testnet).',
    status: 'planned',
  },
  {
    id: 'M6',
    name: 'Pilot hardening',
    summary: 'Security review, rate limits, backups, observability, docs, demo store.',
    status: 'planned',
  },
];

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
