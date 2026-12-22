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
