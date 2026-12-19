import { describe, expect, it } from 'vitest';

import { digitalEntitlementIds } from './entitlements';

const ENTITLEMENT = '6f1c2b7e-3d4a-4b8c-9e0f-112233445566';

describe('digitalEntitlementIds', () => {
  it('returns nothing for an order DTO without entitlements', () => {
    expect(digitalEntitlementIds({ order: { id: 'x' }, downloads: [] })).toEqual([]);
  });

  it('returns the entitlement ids the order DTO carries', () => {
    expect(digitalEntitlementIds({ entitlements: [{ id: ENTITLEMENT }] })).toEqual([ENTITLEMENT]);
  });

  it('ignores malformed entitlement ids rather than mounting a panel for them', () => {
    expect(digitalEntitlementIds({ entitlements: [{ id: 'not-a-uuid' }] })).toEqual([]);
  });
});
