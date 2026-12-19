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
    ...overrides,
  };
}

type Ctx = WitnessContext<Ledger, PurchaseEntitlementPrivateState>;

/**
 * The holder's own entitlement commitment, so the `entitlementPath` witness can look it up in the
 * CALLER's locally-seen ledger (`context.ledger.entitlements`) rather than needing it passed in as
 * a circuit argument. The caller (holder device or a test) must call `rememberCommitment` first --
 * there is no way to derive it from the three scalar witnesses alone without re-running the pure
 * `entitlementCommitment` circuit, and witnesses must stay synchronous and side-effect free.
 */
const knownCommitment = new WeakMap<object, Uint8Array>();
/** An explicitly remembered path wins over a live lookup -- see `rememberPath`. */
const knownPath = new WeakMap<object, MerkleTreePath<Uint8Array>>();

/**
 * Associates a private-state object with the commitment its `entitlementPath` witness should look
 * up live, against whatever the caller currently sees as `context.ledger.entitlements`. Call this
 * once after computing `pureCircuits.entitlementCommitment(...)` for a given private state object,
 * before passing that object into a `proveEntitlement` call. The association is keyed by object
 * identity (a `WeakMap`), not by value, so each distinct private-state object needs its own call --
 * which is also why `PurchaseEntitlementPrivateState` itself does not carry this field: it is
 * compiled-circuit-adjacent bookkeeping, not real caller state.
 */
export function rememberCommitment(
  privateState: PurchaseEntitlementPrivateState,
  commitment: Uint8Array,
): void {
  knownCommitment.set(privateState, commitment);
}

/**
 * Associates a private-state object with an already-computed `MerkleTreePath`, bypassing the live
 * lookup entirely. This is what lets a holder (or a test) prove membership against an OLDER root
 * that `HistoricMerkleTree.checkRoot` still accepts, even after later `issue()` calls have changed
 * what the CURRENT tree/root looks like -- `rememberCommitment`'s live lookup only ever returns a
 * path consistent with the tree as it stands right now, which cannot exercise that property.
 */
export function rememberPath(
  privateState: PurchaseEntitlementPrivateState,
  path: MerkleTreePath<Uint8Array>,
): void {
  knownPath.set(privateState, path);
}

export const witnesses: Witnesses<PurchaseEntitlementPrivateState> = {
  issuerSecretKey: ({ privateState }: Ctx) => [privateState, privateState.issuerSecretKey],
  holderSecret: ({ privateState }: Ctx) => [privateState, privateState.holderSecret],
  entitlementSalt: ({ privateState }: Ctx) => [privateState, privateState.entitlementSalt],
  entitlementPath: ({ ledger: l, privateState }: Ctx) => {
    const remembered = knownPath.get(privateState);
    if (remembered !== undefined) {
      return [privateState, remembered];
    }
    const commitment = knownCommitment.get(privateState);
    if (commitment === undefined) {
      throw new Error(
        'entitlementPath witness: call rememberCommitment or rememberPath on this private state before proveEntitlement',
      );
    }
    const path = l.entitlements.findPathForLeaf(commitment);
    if (path === undefined) {
      throw new Error(
        'entitlementPath witness: commitment is not a member of the entitlements tree',
      );
    }
    return [privateState, path];
  },
};
