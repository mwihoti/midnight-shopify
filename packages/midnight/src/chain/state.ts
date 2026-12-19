import { getPublicStates } from '@midnightntwrk/midnight-js-contracts';
import { ContractState } from '@midnight-ntwrk/compact-runtime';

import { ledger, type Ledger } from '@veilcommerce/contracts-purchase-entitlement';
import type { MidnightEndpoints } from '../index.js';
import { buildPublicDataProvider } from './public-data.js';

export async function readLedgerState(
  endpoints: MidnightEndpoints,
  contractAddress: string,
): Promise<Ledger> {
  const publicDataProvider = buildPublicDataProvider(endpoints);
  const states = await getPublicStates(publicDataProvider, contractAddress);
  const decoded = states.contractState.deserialize({ v9: ContractState });
  return ledger(decoded.data);
}

export async function isProofFulfilled(options: {
  endpoints: MidnightEndpoints;
  contractAddress: string;
  proofRecord: Uint8Array;
}): Promise<boolean> {
  const state = await readLedgerState(options.endpoints, options.contractAddress);
  return state.fulfilled.member(options.proofRecord);
}
