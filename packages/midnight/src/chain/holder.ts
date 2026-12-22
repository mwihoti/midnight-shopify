import { submitCallTx } from '@midnightntwrk/midnight-js-contracts';
import {
  CompiledPurchaseEntitlement,
  emptyPrivateState,
} from '@veilcommerce/contracts-purchase-entitlement';

import type { ChainProviders } from './providers.js';

/** Private-state key the holder's proving session uses. Distinct from the issuer's key. */
export const HOLDER_PRIVATE_STATE_ID = 'purchaseEntitlementHolder';

/** The holder's secret opening of one entitlement (never sent to any server). */
export interface HolderOpening {
  readonly holderSecret: Uint8Array;
  readonly entitlementSalt: Uint8Array;
  /** `storeScope(storeId)`. */
  readonly scope: Uint8Array;
  /** `entitlementIdBytes(entitlementId)`. */
  readonly entitlementId: Uint8Array;
}

export interface ProveEntitlementOptions {
  readonly providers: ChainProviders;
  readonly contractAddress: string;
  readonly opening: HolderOpening;
  /** The server challenge the proof is bound to (32 bytes). */
  readonly challenge: Uint8Array;
  readonly epoch: bigint;
  /** Unix seconds after which the chain refuses the proof (`blockTimeLt`). */
  readonly expiresAtSeconds: bigint;
}

/**
 * Submits `proveEntitlement` as the holder. The circuit asserts the holder's commitment is a member
 * of the entitlements tree and records `proofRecord(challenge, scope, entitlementId)` in `fulfilled`,
 * which a verifier reads with `isProofFulfilled`. A replayed challenge is rejected on chain.
 */
export async function proveEntitlementOnChain(options: ProveEntitlementOptions) {
  const { opening } = options;
  await options.providers.privateStateProvider.forContract(options.contractAddress).set(
    HOLDER_PRIVATE_STATE_ID,
    emptyPrivateState({
      holderSecret: opening.holderSecret,
      entitlementSalt: opening.entitlementSalt,
      scope: opening.scope,
      entitlementId: opening.entitlementId,
    }),
  );
  return submitCallTx(options.providers, {
    compiledContract: CompiledPurchaseEntitlement,
    contractAddress: options.contractAddress,
    circuitId: 'proveEntitlement',
    privateStateId: HOLDER_PRIVATE_STATE_ID,
    args: [
      opening.scope,
      opening.entitlementId,
      options.challenge,
      options.epoch,
      options.expiresAtSeconds,
    ],
  });
}
