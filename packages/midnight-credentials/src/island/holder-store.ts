import { bytesToHex, hexToBytes } from '@veilcommerce/midnight/credential';

import { storageKey } from './state.js';

export interface HolderOpening {
  readonly holderSecret: Uint8Array;
  readonly salt: Uint8Array;
}

/** How the opening was produced: `wallet` openings can be re-derived from the wallet, `device` ones cannot. */
export type HolderOpeningOrigin = 'device' | 'wallet';

export interface StoredHolderOpening extends HolderOpening {
  readonly origin: HolderOpeningOrigin;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type RandomBytes = (length: number) => Uint8Array;

const defaultRandom: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

/**
 * Reads the opening stored for an entitlement. Anything malformed is treated as absent, so a corrupted
 * entry triggers a fresh opening rather than a crash, and the caller decides what that means. Entries
 * written before wallet claims existed have no `origin` and load as `device` (which they were).
 */
export function loadHolderOpening(
  store: KeyValueStore,
  entitlementId: string,
): StoredHolderOpening | undefined {
  const raw = store.getItem(storageKey(entitlementId));
  if (raw === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { holderSecret, salt, origin } = parsed as Record<string, unknown>;
    if (typeof holderSecret !== 'string' || typeof salt !== 'string') return undefined;
    if (!/^[0-9a-f]{64}$/.test(holderSecret) || !/^[0-9a-f]{64}$/.test(salt)) return undefined;
    return {
      holderSecret: hexToBytes(holderSecret),
      salt: hexToBytes(salt),
      origin: origin === 'wallet' ? 'wallet' : 'device',
    };
  } catch {
    return undefined;
  }
}

/** Writes an opening for an entitlement, replacing whatever was stored. */
export function saveHolderOpening(
  store: KeyValueStore,
  entitlementId: string,
  opening: HolderOpening,
  origin: HolderOpeningOrigin,
): void {
  store.setItem(
    storageKey(entitlementId),
    JSON.stringify({
      holderSecret: bytesToHex(opening.holderSecret),
      salt: bytesToHex(opening.salt),
      origin,
    }),
  );
}

/** Returns the stored opening, or generates and stores a new device one. `created` tells the caller which happened. */
export function ensureHolderOpening(
  store: KeyValueStore,
  entitlementId: string,
  random: RandomBytes = defaultRandom,
): { opening: StoredHolderOpening; created: boolean } {
  const existing = loadHolderOpening(store, entitlementId);
  if (existing) return { opening: existing, created: false };
  const opening: StoredHolderOpening = {
    holderSecret: random(32),
    salt: random(32),
    origin: 'device',
  };
  saveHolderOpening(store, entitlementId, opening, 'device');
  return { opening, created: true };
}
