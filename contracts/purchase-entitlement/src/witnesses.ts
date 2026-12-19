// Witness implementations for purchase-entitlement.compact.
//
// Each witness name must equal the `witness` declared in the Compact source and return
// [nextPrivateState, value]. Values come from the caller's private state and are never written to
// the ledger by the runtime; whether a derived value becomes public is decided by the circuit's
// `disclose()` + ledger writes, not here.
//
// Everything a witness needs is carried by the private state object itself. Midnight.js does not
// preserve object identity between calls, so no witness may rely on a side table keyed by it.
//
// This module is also used in the browser: keep it free of `node:*` imports.
import type { MerkleTreePath, WitnessContext } from '@midnight-ntwrk/compact-runtime';

import {
  type Ledger,
  type Witnesses,
  pureCircuits,
} from './managed/purchase-entitlement/contract/index.js';

/** Private state of whoever is calling a circuit (issuer or holder). 32-byte values, high entropy. */
export interface PurchaseEntitlementPrivateState {
  /** Issuer signing secret (only the issuer service holds a real one). */
  readonly issuerSecretKey: Uint8Array;
  /** Holder secret: generated once per buyer device, stored in private state, never sent anywhere. */
  readonly holderSecret: Uint8Array;
  /** Per-entitlement salt used as the persistentCommit opening. */
  readonly entitlementSalt: Uint8Array;
  /** Scope and entitlement id the holder's commitment opens to. */
  readonly scope: Uint8Array;
  readonly entitlementId: Uint8Array;
  /**
   * Explicit Merkle path to use instead of a live lookup. Lets a holder prove against an OLDER root
   * that `HistoricMerkleTree.checkRoot` still accepts after later `issue()` calls moved the tree on.
   */
  readonly entitlementPath?: MerkleTreePath<Uint8Array>;
}

const ZERO32 = new Uint8Array(32);

/** A private state with every witness zeroed (useful for callers that only need one of them). */
export function emptyPrivateState(
  overrides: Partial<PurchaseEntitlementPrivateState> = {},
): PurchaseEntitlementPrivateState {
  return {
    issuerSecretKey: ZERO32,
    holderSecret: ZERO32,
    entitlementSalt: ZERO32,
    scope: ZERO32,
    entitlementId: ZERO32,
    ...overrides,
  };
}

type Ctx = WitnessContext<Ledger, PurchaseEntitlementPrivateState>;

export const witnesses: Witnesses<PurchaseEntitlementPrivateState> = {
  issuerSecretKey: ({ privateState }: Ctx) => [privateState, privateState.issuerSecretKey],
  holderSecret: ({ privateState }: Ctx) => [privateState, privateState.holderSecret],
  entitlementSalt: ({ privateState }: Ctx) => [privateState, privateState.entitlementSalt],
  entitlementPath: ({ ledger: l, privateState }: Ctx) => {
    if (privateState.entitlementPath !== undefined) {
      return [privateState, privateState.entitlementPath];
    }
    const commitment = pureCircuits.entitlementCommitment(
      privateState.holderSecret,
      privateState.scope,
      privateState.entitlementId,
      privateState.entitlementSalt,
    );
    const path = l.entitlements.findPathForLeaf(commitment);
    if (path === undefined) {
      throw new Error(
        'entitlementPath witness: commitment is not a member of the entitlements tree',
      );
    }
    return [privateState, path];
  },
};
