import { describe, expect, it } from 'vitest';

import {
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

  it('marks auth and dashboard navigation as pending M1', () => {
    const pending = PRIMARY_NAV.filter((l) => l.pending).map((l) => l.href);
    expect(pending).toEqual(['/dashboard', '/login', '/register']);
    expect(PRIMARY_NAV.find((l) => l.href === '/pricing')?.pending).toBeUndefined();
  });
});
