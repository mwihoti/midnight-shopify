import { describe, expect, it } from 'vitest';

import {
  ensureHolderOpening,
  loadHolderOpening,
  saveHolderOpening,
  type KeyValueStore,
} from '../src/island/holder-store.js';
import { storageKey } from '../src/island/state.js';

const ENTITLEMENT = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
}

const fill = (byte: number) => (length: number) => new Uint8Array(length).fill(byte);

describe('holder opening store', () => {
  it('generates a 32-byte secret and salt once and reuses them', () => {
    const store = memoryStore();
    const first = ensureHolderOpening(store, ENTITLEMENT, fill(7));
    expect(first.created).toBe(true);
    expect(first.opening.holderSecret).toHaveLength(32);
    expect(first.opening.salt).toHaveLength(32);
    expect(store.data.has(storageKey(ENTITLEMENT))).toBe(true);

    const second = ensureHolderOpening(store, ENTITLEMENT, fill(9));
    expect(second.created).toBe(false);
    expect(second.opening.holderSecret).toEqual(first.opening.holderSecret);
    expect(second.opening.salt).toEqual(first.opening.salt);
  });

  it('round-trips through the stored hex form', () => {
    const store = memoryStore();
    const { opening } = ensureHolderOpening(store, ENTITLEMENT, fill(3));
    expect(loadHolderOpening(store, ENTITLEMENT)).toEqual(opening);
  });

  it('treats absent or malformed entries as missing', () => {
    const store = memoryStore();
    expect(loadHolderOpening(store, ENTITLEMENT)).toBeUndefined();
    store.data.set(storageKey(ENTITLEMENT), '{not json');
    expect(loadHolderOpening(store, ENTITLEMENT)).toBeUndefined();
    store.data.set(
      storageKey(ENTITLEMENT),
      JSON.stringify({ holderSecret: 'zz', salt: 'aa'.repeat(32) }),
    );
    expect(loadHolderOpening(store, ENTITLEMENT)).toBeUndefined();
    store.data.set(
      storageKey(ENTITLEMENT),
      JSON.stringify({ holderSecret: 'aa'.repeat(31), salt: 'aa'.repeat(32) }),
    );
    expect(loadHolderOpening(store, ENTITLEMENT)).toBeUndefined();
  });

  it('tracks whether an opening came from a wallet, defaulting legacy entries to device', () => {
    const store = memoryStore();
    // Entries written before wallet claims existed carry no origin: they were device-generated.
    store.data.set(
      storageKey(ENTITLEMENT),
      JSON.stringify({ holderSecret: 'ab'.repeat(32), salt: 'cd'.repeat(32) }),
    );
    expect(loadHolderOpening(store, ENTITLEMENT)?.origin).toBe('device');

    saveHolderOpening(
      store,
      ENTITLEMENT,
      { holderSecret: new Uint8Array(32).fill(1), salt: new Uint8Array(32).fill(2) },
      'wallet',
    );
    const loaded = loadHolderOpening(store, ENTITLEMENT);
    expect(loaded?.origin).toBe('wallet');
    expect(loaded?.holderSecret).toEqual(new Uint8Array(32).fill(1));

    // An unknown origin value degrades to device rather than failing the whole entry.
    store.data.set(
      storageKey(ENTITLEMENT),
      JSON.stringify({ holderSecret: 'ab'.repeat(32), salt: 'cd'.repeat(32), origin: 'cloud' }),
    );
    expect(loadHolderOpening(store, ENTITLEMENT)?.origin).toBe('device');
  });

  it('generated openings report the device origin', () => {
    const store = memoryStore();
    expect(ensureHolderOpening(store, ENTITLEMENT, fill(7)).opening.origin).toBe('device');
    expect(loadHolderOpening(store, ENTITLEMENT)?.origin).toBe('device');
  });
});
