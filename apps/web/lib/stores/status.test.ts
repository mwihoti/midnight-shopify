import { STORE_STATUSES } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  STORE_STATUS_BADGE_VARIANTS,
  STORE_STATUS_DESCRIPTIONS,
  STORE_STATUS_LABELS,
  canManageStore,
  isPublished,
  isStoreStatus,
  statusForAction,
  storeStatusActions,
  storeStatusBadgeVariant,
  storeStatusLabel,
} from './status';

describe('store status presentation', () => {
  it('covers every status of the shared enum', () => {
    for (const status of STORE_STATUSES) {
      expect(STORE_STATUS_LABELS[status]).toBeTruthy();
      expect(STORE_STATUS_DESCRIPTIONS[status]).toBeTruthy();
      expect(STORE_STATUS_BADGE_VARIANTS[status]).toBeTruthy();
      expect(isStoreStatus(status)).toBe(true);
    }
    expect(isStoreStatus('deleted')).toBe(false);
    expect(isStoreStatus(undefined)).toBe(false);
  });

  it('ties the address rule to the first publication, not to the status', () => {
    expect(STORE_STATUS_DESCRIPTIONS.draft).toContain('published for the first time');
    expect(STORE_STATUS_DESCRIPTIONS.published).toContain('fixed');
    // "slug" is API jargon and, worse, was the thing wrongly described as a draft-only field.
    for (const description of Object.values(STORE_STATUS_DESCRIPTIONS)) {
      expect(description).not.toMatch(/slug/i);
    }
    for (const action of [...storeStatusActions('draft'), ...storeStatusActions('published')]) {
      expect(action.confirmation).not.toMatch(/slug/i);
    }
  });

  it('maps labels and badge variants, falling back for unknown API strings', () => {
    expect(storeStatusLabel('published')).toBe('Published');
    expect(storeStatusBadgeVariant('published')).toBe('success');
    expect(storeStatusBadgeVariant('draft')).toBe('secondary');
    expect(storeStatusBadgeVariant('archived')).toBe('outline');
    expect(storeStatusLabel('weird')).toBe('weird');
    expect(storeStatusBadgeVariant('weird')).toBe('outline');
  });

  it('only published stores are public', () => {
    expect(isPublished({ status: 'published' })).toBe(true);
    expect(isPublished({ status: 'draft' })).toBe(false);
    expect(isPublished({ status: 'archived' })).toBe(false);
  });

  it('owners and admins manage, members read', () => {
    expect(canManageStore('owner')).toBe(true);
    expect(canManageStore('admin')).toBe(true);
    expect(canManageStore('member')).toBe(false);
  });

  it('offers publish/archive on drafts, unpublish/archive when published, restore when archived', () => {
    expect(storeStatusActions('draft').map((a) => a.id)).toEqual(['publish', 'archive']);
    expect(storeStatusActions('published').map((a) => a.id)).toEqual(['unpublish', 'archive']);
    expect(storeStatusActions('archived').map((a) => a.id)).toEqual(['unpublish']);
    // `archived -> published` is not an allowed arc (the API answers 409), so an archived store
    // offers the restore to draft only and nothing labelled "Publish".
    expect(storeStatusActions('archived').map((a) => a.target)).toEqual(['draft']);
    expect(storeStatusActions('archived').map((a) => a.label)).toEqual(['Restore as draft']);
    // The Playwright suite matches `{ name: 'Publish', exact: true }`: exactly one label may be it.
    const labels = STORE_STATUSES.flatMap((s) => storeStatusActions(s).map((a) => a.label));
    expect(labels.filter((label) => label === 'Publish')).toHaveLength(1);
    for (const status of STORE_STATUSES) {
      for (const action of storeStatusActions(status)) {
        expect(action.target).not.toBe(status);
        expect(statusForAction(action.id)).toBe(action.target);
        expect(action.confirmation.length).toBeGreaterThan(20);
      }
    }
  });

  it('refuses unknown action ids', () => {
    expect(statusForAction('delete')).toBeUndefined();
    expect(statusForAction('')).toBeUndefined();
  });
});
