// midnight-js 5.0.2 providers for the vault contract, built around a connected DApp Connector (4.1.0)
// wallet. Browser only. Mirrors the upstream Hushh frontend (frontend/src/lib/midnight/wallet.ts) minus the
// in-page dev wallet: the buyer's own wallet balances, pays fees (DUST), signs and submits.
//
//   zkConfigProvider     FetchZkConfigProvider over <zkAssetsBase>/hushh_vault (keys/, zkir/, compiler/ are
//                        served by apps/web from public/hushh/zk; see scripts/zk-export.mjs)
//   proofProvider        the wallet's getProvingProvider (Lace >= 2.1, 1AM) or, as a fallback the buyer
//                        picks explicitly, an http proof server (Lace's default is http://localhost:6300)
//   publicDataProvider   indexer URIs the wallet reports in getConfiguration() (overridable by the host)
//   walletProvider /     dappConnectorWalletProviders: balanceUnsealedTransaction + submitTransaction
//   midnightProvider
//   privateStateProvider in memory: Hushh keeps no secret in private state (the deposit circuit has no
//                        witness at all), so nothing needs to persist across page loads.
import type { Configuration, WalletConnectedAPI } from '@midnightntwrk/dapp-connector-api';
import { CostModel } from '@midnightntwrk/ledger-v9';
import {
  dappConnectorProofProvider,
  dappConnectorWalletProviders,
} from '@midnightntwrk/midnight-js-dapp-connector-proof-provider';
import { FetchZkConfigProvider } from '@midnightntwrk/midnight-js-fetch-zk-config-provider';
import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';
import type {
  MidnightProviders,
  PrivateStateProvider,
  ProofProvider,
  ZKConfigProvider,
} from '@midnightntwrk/midnight-js-types';

import type { PayStep } from './text.js';

export interface IndexerEndpoints {
  readonly queryURL: string;
  readonly subscriptionURL: string;
}

/** Where proofs are made. The buyer chooses; the island never guesses a proof server URL on its own. */
export type ProofBackend =
  { readonly kind: 'wallet' } | { readonly kind: 'proof-server'; readonly url: string };

/** Name of the compiled contract directory under the zk assets base (matches scripts/zk-export.mjs). */
export const VAULT_ZK_DIR = 'hushh_vault';
/** How long a built transaction stays valid. */
export const TX_TTL_SECONDS = 3600;

function validUrl(raw: unknown, schemes: readonly string[]): string | undefined {
  if (typeof raw !== 'string' || raw === '') return undefined;
  try {
    const u = new URL(raw);
    return schemes.includes(u.protocol) && u.host !== '' ? raw : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Indexer endpoints: the host's override wins, otherwise what the wallet reports. Error messages name
 * fields, never values (a preprod indexer URI can carry a Blockfrost project id).
 */
export function indexerFromConfiguration(
  cfg: Pick<Configuration, 'indexerUri' | 'indexerWsUri'>,
  override?: IndexerEndpoints | undefined,
): IndexerEndpoints {
  const queryURL =
    validUrl(override?.queryURL, ['http:', 'https:']) ??
    validUrl(cfg.indexerUri, ['http:', 'https:']);
  const subscriptionURL =
    validUrl(override?.subscriptionURL, ['ws:', 'wss:']) ??
    validUrl(cfg.indexerWsUri, ['ws:', 'wss:']);
  if (!queryURL || !subscriptionURL) {
    throw new Error(
      'The wallet did not report a usable indexer (indexerUri / indexerWsUri) and no override was configured.',
    );
  }
  return { queryURL, subscriptionURL };
}

/** `http(s)://host[:port][/path]`, or undefined when unusable. */
export function validProofServerUrl(raw: string): string | undefined {
  return validUrl(raw.trim(), ['http:', 'https:']);
}

/** Absolute URL of a contract's zk assets. `base` may be a path (`/hushh/zk`) or an http(s) URL. */
export function zkAssetsUrl(base: string, contract: string, origin: string): string {
  const trimmed = base.replace(/\/+$/, '');
  const path = `${trimmed}/${contract}`;
  return /^https?:\/\//.test(path) ? path : new URL(path, origin).toString();
}

type ContractAddr = Parameters<PrivateStateProvider['forContract']>[0];
type SigningKey = Parameters<PrivateStateProvider['setSigningKey']>[1];
type ContractStates = ReturnType<PrivateStateProvider['forContract']>;

/**
 * In-memory PrivateStateProvider (midnight-js 5.0.2 shape). Hushh stores no secrets in private state: every
 * witness secret is loaded for one call through a holder (vendor/hushh-sdk/src/witnesses.ts), and the
 * buyer's `deposit` has no witness. Export/import are deliberately unsupported.
 */
export function memoryPrivateStateProvider(): PrivateStateProvider {
  const states = new Map<string, Map<string, unknown>>();
  const keys = new Map<string, SigningKey>();
  const unsupported = (): Promise<never> =>
    Promise.reject(new Error('private state export/import is not supported in the Hushh island'));
  const scoped = (address: ContractAddr): Map<string, unknown> => {
    const id = String(address);
    let m = states.get(id);
    if (!m) states.set(id, (m = new Map()));
    return m;
  };
  return {
    forContract(contractAddress: ContractAddr): ContractStates {
      const m = scoped(contractAddress);
      return {
        contractAddress,
        get: async (id) => (m.has(id) ? m.get(id) : null),
        set: async (id, s) => void m.set(id, s),
        remove: async (id) => void m.delete(id),
        clear: async () => m.clear(),
        exportPrivateStates: unsupported,
        importPrivateStates: unsupported,
      };
    },
    clearAll: async () => states.clear(),
    setSigningKey: async (a, k) => void keys.set(String(a), k),
    getSigningKey: async (a) => keys.get(String(a)) ?? null,
    removeSigningKey: async (a) => void keys.delete(String(a)),
    clearSigningKeys: async () => keys.clear(),
    exportSigningKeys: unsupported,
    importSigningKeys: unsupported,
  };
}

type ProvingApi = Pick<WalletConnectedAPI, 'getProvingProvider'>;

async function proofProviderFor(
  api: ProvingApi,
  backend: ProofBackend,
  zkConfigProvider: ZKConfigProvider<string>,
): Promise<ProofProvider> {
  if (backend.kind === 'proof-server') {
    const url = validProofServerUrl(backend.url);
    if (!url) throw new Error('The proof server URL must be an http(s) URL.');
    return httpClientProofProvider({ url, zkConfigProvider });
  }
  if (typeof api.getProvingProvider !== 'function') {
    throw new Error(
      'This wallet does not expose getProvingProvider; pick "Prove with a local proof server" instead.',
    );
  }
  return dappConnectorProofProvider(api, zkConfigProvider, CostModel.initialCostModel());
}

/** Report prove -> wallet -> submit as they happen (the island shows the step). */
function withProgress(p: MidnightProviders, onStep: (step: PayStep) => void): MidnightProviders {
  return {
    ...p,
    proofProvider: {
      supportedEras: p.proofProvider.supportedEras,
      proveTx: (tx, cfg) => {
        onStep('proving');
        return p.proofProvider.proveTx(tx, cfg);
      },
    },
    walletProvider: {
      supportedEras: p.walletProvider.supportedEras,
      getCoinPublicKey: () => p.walletProvider.getCoinPublicKey(),
      getEncryptionPublicKey: () => p.walletProvider.getEncryptionPublicKey(),
      balanceTx: (tx, ttl) => {
        onStep('wallet');
        return p.walletProvider.balanceTx(tx, ttl);
      },
    },
    midnightProvider: {
      supportedEras: p.midnightProvider.supportedEras,
      submitTx: (tx) => {
        onStep('submitting');
        return p.midnightProvider.submitTx(tx);
      },
    },
  };
}

export interface VaultProviderOptions {
  readonly networkId: string;
  readonly zkAssetsBase: string;
  /** `window.location.origin`; makes a path-style `zkAssetsBase` absolute. */
  readonly origin: string;
  readonly indexer: IndexerEndpoints;
  readonly proofBackend: ProofBackend;
  readonly onStep: (step: PayStep) => void;
}

type ConnectorApi = Pick<
  WalletConnectedAPI,
  'getShieldedAddresses' | 'balanceUnsealedTransaction' | 'submitTransaction' | 'getProvingProvider'
>;

export async function buildVaultProviders(
  api: ConnectorApi,
  opts: VaultProviderOptions,
): Promise<MidnightProviders> {
  const zkConfigProvider = new FetchZkConfigProvider<string>(
    zkAssetsUrl(opts.zkAssetsBase, VAULT_ZK_DIR, opts.origin),
    { fetchFunc: ((input, init) => fetch(input, init)) as typeof fetch },
  );
  const [proofProvider, connector] = await Promise.all([
    proofProviderFor(api, opts.proofBackend, zkConfigProvider),
    dappConnectorWalletProviders(api),
  ]);
  const providers: MidnightProviders = {
    privateStateProvider: memoryPrivateStateProvider(),
    publicDataProvider: indexerPublicDataProvider({
      queryURL: opts.indexer.queryURL,
      subscriptionURL: opts.indexer.subscriptionURL,
    }),
    zkConfigProvider,
    proofProvider,
    walletProvider: connector.walletProvider,
    midnightProvider: connector.midnightProvider,
    config: { networkId: opts.networkId, ttlSeconds: TX_TTL_SECONDS },
  };
  return withProgress(providers, opts.onStep);
}
