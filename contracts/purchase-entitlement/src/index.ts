// Public entry point for the purchase-entitlement contract bindings (M0 spike).
//
// The generated code under src/managed/ is produced by `pnpm contracts:compile` (Compact 0.37.0)
// and is gitignored; this module re-exports it with a stable path and wraps it in the Midnight.js 6
// `CompiledContract` shape that deployContract / submitCallTx consume (pattern from
// midnightntwrk/midnight-examples hello-world `contract/index.ts`).
import { CompiledContract } from '@midnightntwrk/midnight-js-protocol/v9/compact-js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Contract } from './managed/purchase-entitlement/contract/index.js';
import { witnesses } from './witnesses.js';

export {
  Contract,
  ledger,
  pureCircuits,
  type Ledger,
  type Witnesses,
  type ImpureCircuits,
  type PureCircuits,
} from './managed/purchase-entitlement/contract/index.js';
export { witnesses, emptyPrivateState, type PurchaseEntitlementPrivateState } from './witnesses.js';

/** Names of the provable (impure) circuits, for ZK config providers. */
export type PurchaseEntitlementCircuitId = 'issue' | 'revoke' | 'proveEntitlement';
export const PURCHASE_ENTITLEMENT_CIRCUITS: readonly PurchaseEntitlementCircuitId[] = [
  'issue',
  'revoke',
  'proveEntitlement',
];

/** Directory holding compiler/, zkir/ and (after `compile:zk`) keys/ for this contract. */
export const purchaseEntitlementZkConfigPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'managed',
  'purchase-entitlement',
);

/** Midnight.js 6 compiled-contract handle: witnesses + on-disk ZK assets. */
export const CompiledPurchaseEntitlement = CompiledContract.make(
  'PurchaseEntitlement',
  Contract,
).pipe(
  CompiledContract.withWitnesses(witnesses),
  CompiledContract.withCompiledFileAssets(purchaseEntitlementZkConfigPath),
);
