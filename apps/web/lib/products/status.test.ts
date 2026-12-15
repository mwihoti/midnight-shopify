import { PRODUCT_ASSET_STATES, PRODUCT_STATUSES } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  PRODUCT_STATUS_BADGE_VARIANTS,
  PRODUCT_STATUS_DESCRIPTIONS,
  PRODUCT_STATUS_LABELS,
  isProductPublished,
  isProductStatus,
  productAssetStateBadgeVariant,
  productAssetStateLabel,
  productStatusActions,
  productStatusBadgeVariant,
  productStatusLabel,
  statusForProductAction,
} from './status';

describe('status presentation', () => {
  it('labels, descriptions and variants cover every status exactly', () => {
    expect(Object.keys(PRODUCT_STATUS_LABELS).sort()).toEqual([...PRODUCT_STATUSES].sort());
    expect(Object.keys(PRODUCT_STATUS_DESCRIPTIONS).sort()).toEqual([...PRODUCT_STATUSES].sort());
    expect(Object.keys(PRODUCT_STATUS_BADGE_VARIANTS).sort()).toEqual([...PRODUCT_STATUSES].sort());
  });

  it('shows an unknown status as received and falls back to outline', () => {
    expect(isProductStatus('retired')).toBe(false);
    expect(productStatusLabel('retired')).toBe('retired');
    expect(productStatusBadgeVariant('retired')).toBe('outline');
  });

  it('only `published` counts as published', () => {
    expect(isProductPublished({ status: 'published' })).toBe(true);
    expect(isProductPublished({ status: 'draft' })).toBe(false);
    expect(isProductPublished({ status: 'archived' })).toBe(false);
  });
});

describe('asset state presentation', () => {
  it('labels every verification state and falls back for an unknown one', () => {
    for (const state of PRODUCT_ASSET_STATES) {
      expect(productAssetStateLabel(state)).not.toBe(state);
      expect(productAssetStateBadgeVariant(state)).not.toBe('outline');
    }
    expect(productAssetStateLabel('scanned')).toBe('scanned');
    expect(productAssetStateBadgeVariant('scanned')).toBe('outline');
  });
});

describe('productStatusActions', () => {
  it('offers exactly the arcs the API allows', () => {
    expect(productStatusActions('draft').map((action) => action.id)).toEqual([
      'publish',
      'archive',
    ]);
    expect(productStatusActions('published').map((action) => action.id)).toEqual([
      'unpublish',
      'archive',
    ]);
    // archived -> published is not an allowed arc (409); restore to draft first.
    expect(productStatusActions('archived').map((action) => action.id)).toEqual(['restore']);
  });

  it('never offers a button whose target the API would refuse', () => {
    for (const status of PRODUCT_STATUSES) {
      for (const action of productStatusActions(status)) {
        expect(statusForProductAction(action.id)).toBe(action.target);
        expect(action.target).not.toBe(status);
      }
    }
  });

  it('gives every button a confirmation sentence', () => {
    for (const status of PRODUCT_STATUSES) {
      for (const action of productStatusActions(status)) {
        expect(action.confirmation.length).toBeGreaterThan(20);
        expect(action.label).not.toBe('');
      }
    }
  });
});

describe('statusForProductAction', () => {
  it('maps the four action ids and nothing else', () => {
    expect(statusForProductAction('publish')).toBe('published');
    expect(statusForProductAction('unpublish')).toBe('draft');
    expect(statusForProductAction('restore')).toBe('draft');
    expect(statusForProductAction('archive')).toBe('archived');
    expect(statusForProductAction('delete')).toBeUndefined();
    expect(statusForProductAction('')).toBeUndefined();
  });
});
