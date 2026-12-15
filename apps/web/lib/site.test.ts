import { describe, expect, it } from 'vitest';

import {
  MERCHANT_NAV,
  PRE_ALPHA_LABEL,
  PRIMARY_NAV,
  SITE_DESCRIPTION,
  SITE_TAGLINE,
  productPath,
  storePath,
} from './site';

describe('storefront paths', () => {
  it('builds path-based store and product URLs', () => {
    expect(storePath('acme-prints')).toBe('/s/acme-prints');
    expect(productPath('acme-prints', 'poster-a3')).toBe('/s/acme-prints/products/poster-a3');
  });

  it('encodes unexpected characters defensively', () => {
    expect(storePath('a b')).toBe('/s/a%20b');
    expect(productPath('acme prints', 'a/b')).toBe('/s/acme%20prints/products/a%2Fb');
  });

  it('addresses a public product by slug only (no id, no file address)', () => {
    // M2 gate: the public URL space contains no asset address and no product id. `productPath` is
    // the only public product URL builder, and it is built from the two slugs alone.
    const path = productPath('acme-prints', 'poster-a3');
    expect(path).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
    expect(path).not.toMatch(/\.(pdf|zip|epub|png|jpe?g|mp3|mp4|txt|md)$/i);
    expect(path.startsWith(storePath('acme-prints'))).toBe(true);
  });
});

describe('site copy (plan sections 1 and 7 trust boundary)', () => {
  it('carries the pre-alpha label verbatim', () => {
    expect(PRE_ALPHA_LABEL).toBe('provisional name · pre-alpha · testnet only');
  });

  it('never claims anonymity or private payments', () => {
    for (const text of [SITE_TAGLINE, SITE_DESCRIPTION]) {
      expect(text).not.toMatch(/anonym/i);
      expect(text).not.toMatch(/private payment/i);
      expect(text).not.toMatch(/untraceable|invisible/i);
    }
    expect(SITE_DESCRIPTION).toMatch(/settle with your provider/i);
    expect(SITE_TAGLINE).toMatch(/Midnight testnet/);
  });

  it('no longer marks auth and dashboard navigation as pending (M1 delivered them)', () => {
    expect(PRIMARY_NAV.map((l) => l.href)).toEqual([
      '/pricing',
      '/dashboard',
      '/login',
      '/register',
    ]);
    expect(PRIMARY_NAV.filter((l) => l.pending)).toEqual([]);
  });

  it('lists the merchant shell navigation', () => {
    expect(MERCHANT_NAV.map((l) => [l.href, l.label])).toEqual([
      ['/dashboard', 'Stores'],
      ['/dashboard/stores/new', 'New store'],
    ]);
  });
});
