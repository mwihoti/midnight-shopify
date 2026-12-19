import { bytesToHex, hexToBytes } from '@veilcommerce/midnight/credential';

import { storageKey } from './state.js';

export interface HolderOpening {
  readonly holderSecret: Uint8Array;
  readonly salt: Uint8Array;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type RandomBytes = (length: number) => Uint8Array;

const defaultRandom: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

/**
 * Reads the opening stored for an entitlement. Anything malformed is treated as absent, so a corrupted
 * entry triggers a fresh opening rather than a crash, and the caller decides what that means.
 */
export function loadHolderOpening(
  store: KeyValueStore,
  entitlementId: string,
): HolderOpening | undefined {
  const raw = store.getItem(storageKey(entitlementId));
  if (raw === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { holderSecret, salt } = parsed as Record<string, unknown>;
    if (typeof holderSecret !== 'string' || typeof salt !== 'string') return undefined;
    if (!/^[0-9a-f]{64}$/.test(holderSecret) || !/^[0-9a-f]{64}$/.test(salt)) return undefined;
    return { holderSecret: hexToBytes(holderSecret), salt: hexToBytes(salt) };
  } catch {
    return undefined;
  }
}

/** Returns the stored opening, or generates and stores a new one. `created` tells the caller which happened. */
export function ensureHolderOpening(
  store: KeyValueStore,
  entitlementId: string,
  random: RandomBytes = defaultRandom,
): { opening: HolderOpening; created: boolean } {
  const existing = loadHolderOpening(store, entitlementId);
  if (existing) return { opening: existing, created: false };
  const opening: HolderOpening = { holderSecret: random(32), salt: random(32) };
  store.setItem(
    storageKey(entitlementId),
    JSON.stringify({
      holderSecret: bytesToHex(opening.holderSecret),
      salt: bytesToHex(opening.salt),
    }),
  );
  return { opening, created: true };
}
