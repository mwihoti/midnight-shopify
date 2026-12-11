import { describe, expect, it } from 'vitest';

import { LACE_RDNS, SUPPORTED_CONNECTOR_MAJOR, discoverWallets } from '../../src/island/wallets.js';

const connector = (over: Record<string, unknown> = {}) => ({
  rdns: LACE_RDNS,
  name: 'Lace',
  icon: 'data:image/svg+xml;base64,',
  apiVersion: '4.1.0',
  connect: async () => ({}),
  ...over,
});

describe('discoverWallets', () => {
  it('returns nothing when window.midnight is absent or not an object', () => {
    expect(discoverWallets(undefined)).toEqual([]);
    expect(discoverWallets({})).toEqual([]);
    expect(discoverWallets({ midnight: 'nope' })).toEqual([]);
    expect(discoverWallets({ midnight: null })).toEqual([]);
  });

  it('lists every 4.x connector regardless of its (random) key, sorted by name', () => {
    const root = {
      midnight: {
        'c0ffee-1': connector({ name: 'Zed Wallet', rdns: 'com.example.zed' }),
        'b4d-key': connector(),
        '1am': connector({ name: '1AM', rdns: 'app.1am', apiVersion: 'v4.0.1' }),
      },
    };
    const found = discoverWallets(root);
    expect(found.map((w) => w.name)).toEqual(['1AM', 'Lace', 'Zed Wallet']);
    expect(found.map((w) => w.key)).toEqual(['1am', 'b4d-key', 'c0ffee-1']);
    expect(found[1]?.rdns).toBe(LACE_RDNS);
    expect(found[1]?.api).toBe(root.midnight['b4d-key']);
  });

  it(`ignores connectors that are not API major ${SUPPORTED_CONNECTOR_MAJOR}, lack connect(), or are junk`, () => {
    const root = {
      midnight: {
        old: connector({ apiVersion: '3.2.0' }),
        future: connector({ apiVersion: '5.0.0' }),
        noConnect: { ...connector(), connect: 'not a function' },
        noVersion: { ...connector(), apiVersion: undefined },
        junk: 42,
        nullish: null,
        ok: connector(),
      },
    };
    const found = discoverWallets(root);
    expect(found.map((w) => w.key)).toEqual(['ok']);
  });

  it('fills a display name when the connector reports none', () => {
    const found = discoverWallets({ midnight: { x: connector({ name: '', rdns: undefined }) } });
    expect(found[0]?.name).toBe('Midnight wallet');
    expect(found[0]?.rdns).toBe('');
  });
});
