// The ownership proof itself: connect the DApp Connector wallet's providers to the purchase-entitlement
// contract and submit proveEntitlement as a real transaction. Loaded lazily by mount.ts so the DOM panel
// and its tests never pull in the Midnight.js graph.
import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';
import { CostModel } from '@midnightntwrk/ledger-v9';
import {
  dappConnectorNetwork,
  dappConnectorProofProvider,
  dappConnectorWalletProviders,
} from '@midnightntwrk/midnight-js-dapp-connector-proof-provider';
import { CompiledContract } from '@midnightntwrk/midnight-js-protocol/v9/compact-js';
import { FetchZkConfigProvider } from '@midnightntwrk/midnight-js-fetch-zk-config-provider';
import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';
import { submitCallTx } from '@midnightntwrk/midnight-js-contracts';
import type {
  MidnightProviders,
  PrivateStateProvider,
  ProofProvider,
  ZKConfigProvider,
} from '@midnightntwrk/midnight-js-types';
import { Contract, witnesses } from '@veilcommerce/contracts-purchase-entitlement/browser';
import type { HolderOpening } from './holder-store.js';
import { assertSameNetwork, assertTestNetwork } from './network.js';

export const PURCHASE_ENTITLEMENT_ZK_DIR = 'purchase-entitlement';
export const PROVING_PRIVATE_STATE_ID = 'veilcommerce-credential-holder';
const TX_TTL_SECONDS = 3600;

export interface ProveRequest {
  readonly api: ConnectedAPI;
  readonly networkId: string;
  readonly contractAddress: string;
  readonly zkAssetsBase: string;
  readonly origin: string;
  readonly opening: HolderOpening;
  readonly scope: Uint8Array;
  readonly entitlementId: Uint8Array;
  readonly challenge: Uint8Array;
  readonly epoch: bigint;
  readonly deadline: bigint;
  readonly proofServerUrl?: string | undefined;
}

export interface ProveResult {
  readonly txId: string;
}

type Store = Map<string, unknown>;

/** In-memory PrivateStateProvider (midnight-js 6 has no in-memory store of its own). Holder secrets live here
 * only for the lifetime of the page; export and import are refused so they cannot leave the device. */
export function memoryPrivateStateProvider(): PrivateStateProvider {
  const stores = new Map<string, Store>();
  const signingKeys = new Map<string, unknown>();
  const refused = (): Promise<never> =>
    Promise.reject(new Error('private state export and import are not available in this panel'));
  const scoped = (address: unknown): Store => {
    const id = String(address).toLowerCase();
    let store = stores.get(id);
    if (!store) {
      store = new Map();
      stores.set(id, store);
    }
    return store;
  };
  return {
    forContract(contractAddress: unknown) {
      const store = scoped(contractAddress);
      return {
        contractAddress,
        get: async (id: string) => (store.has(id) ? store.get(id) : null),
        set: async (id: string, state: unknown) => void store.set(id, state),
        remove: async (id: string) => void store.delete(id),
        clear: async () => store.clear(),
      } as unknown as ReturnType<PrivateStateProvider['forContract']>;
    },
    clearAll: async () => stores.clear(),
    setSigningKey: async (address: unknown, key: unknown) =>
      void signingKeys.set(String(address).toLowerCase(), key),
    getSigningKey: async (address: unknown) =>
      (signingKeys.get(String(address).toLowerCase()) ?? null) as never,
    removeSigningKey: async (address: unknown) =>
      void signingKeys.delete(String(address).toLowerCase()),
    clearSigningKeys: async () => signingKeys.clear(),
    exportPrivateStates: refused,
    importPrivateStates: refused,
    exportSigningKeys: refused,
    importSigningKeys: refused,
  } as unknown as PrivateStateProvider;
}

function absoluteZkUrl(base: string, origin: string): string {
  const path = `${base.replace(/\/+$/, '')}/${PURCHASE_ENTITLEMENT_ZK_DIR}`;
  return /^https?:\/\//.test(path) ? path : new URL(path, origin).toString();
}

function validHttpUrl(raw: string): string {
  const url = new URL(raw.trim());
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The proof server URL must be an http(s) URL.');
  }
  return url.toString();
}

export async function proveOwnership(request: ProveRequest): Promise<ProveResult> {
  const cfg = await dappConnectorNetwork(request.api);
  assertSameNetwork(cfg.networkId, request.networkId);
  assertTestNetwork(request.networkId);

  const zkConfigProvider = new FetchZkConfigProvider<string>(
    absoluteZkUrl(request.zkAssetsBase, request.origin),
    { fetchFunc: ((input, init) => fetch(input, init)) as typeof fetch },
  );
  const [connector, proofProvider] = await Promise.all([
    dappConnectorWalletProviders(request.api),
    request.proofServerUrl
      ? Promise.resolve<ProofProvider>(
          httpClientProofProvider({
            url: validHttpUrl(request.proofServerUrl),
            zkConfigProvider: zkConfigProvider as unknown as ZKConfigProvider<string>,
          }),
        )
      : dappConnectorProofProvider(
          request.api,
          zkConfigProvider as unknown as ZKConfigProvider<string>,
          CostModel.initialCostModel(),
        ),
  ]);

  const providers: MidnightProviders = {
    privateStateProvider: memoryPrivateStateProvider(),
    publicDataProvider: indexerPublicDataProvider({
      queryURL: cfg.indexer.queryURL,
      subscriptionURL: cfg.indexer.subscriptionURL,
    }),
    zkConfigProvider: zkConfigProvider as unknown as MidnightProviders['zkConfigProvider'],
    proofProvider,
    walletProvider: connector.walletProvider,
    midnightProvider: connector.midnightProvider,
    config: { networkId: request.networkId, ttlSeconds: TX_TTL_SECONDS },
  } as unknown as MidnightProviders;

  const compiledContract = CompiledContract.make('PurchaseEntitlement', Contract).pipe(
    CompiledContract.withWitnesses(witnesses),
  );

  await providers.privateStateProvider
    .forContract(request.contractAddress as never)
    .set(PROVING_PRIVATE_STATE_ID, {
      issuerSecretKey: new Uint8Array(32),
      holderSecret: request.opening.holderSecret,
      entitlementSalt: request.opening.salt,
      scope: request.scope,
      entitlementId: request.entitlementId,
    } as never);

  const result = (await submitCallTx(
    providers as never,
    {
      compiledContract,
      contractAddress: request.contractAddress,
      circuitId: 'proveEntitlement',
      privateStateId: PROVING_PRIVATE_STATE_ID,
      args: [
        request.scope,
        request.entitlementId,
        request.challenge,
        request.epoch,
        request.deadline,
      ],
    } as never,
  )) as unknown as { public: { txId?: string; txHash?: string } };

  const txId = result.public.txId ?? result.public.txHash;
  if (!txId) throw new Error('the proof transaction returned without a transaction id');
  return { txId };
}
