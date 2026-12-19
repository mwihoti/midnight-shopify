import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { levelPrivateStateProvider } from '@midnightntwrk/midnight-js-level-private-state-provider';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { createMidnightProviders } from '@midnightntwrk/midnight-js-utils';

import {
  type PurchaseEntitlementCircuitId,
  purchaseEntitlementZkConfigPath,
} from '@veilcommerce/contracts-purchase-entitlement';

import type { MidnightEndpoints } from '../index.js';
import { buildPublicDataProvider } from './public-data.js';
import type { SeedWallet } from './wallet.js';

export interface ChainProvidersOptions {
  readonly endpoints: MidnightEndpoints;
  readonly wallet: SeedWallet;
  readonly privateStateStoreName: string;
  readonly privateStatePassword: string;
}

export function buildChainProviders(options: ChainProvidersOptions) {
  const zkConfigProvider = new NodeZkConfigProvider<PurchaseEntitlementCircuitId>(
    purchaseEntitlementZkConfigPath,
  );
  return createMidnightProviders({
    privateStateProvider: levelPrivateStateProvider({
      privateStateStoreName: options.privateStateStoreName,
      signingKeyStoreName: `${options.privateStateStoreName}-signing-keys`,
      privateStoragePasswordProvider: () => options.privateStatePassword,
      accountId: options.wallet.getCoinPublicKey(),
    }),
    publicDataProvider: buildPublicDataProvider(options.endpoints),
    zkConfigProvider,
    proofProvider: httpClientProofProvider(options.endpoints.proofServerUrl, zkConfigProvider),
    walletProvider: options.wallet.walletProvider,
    midnightProvider: options.wallet.midnightProvider,
    config: { networkId: options.endpoints.networkId, ttlSeconds: 3600 },
  });
}

export type ChainProviders = ReturnType<typeof buildChainProviders>;
