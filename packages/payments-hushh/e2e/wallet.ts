// Node-side wallet and midnight-js provider plumbing for the Hushh LOCALNET e2e (ported from the upstream
// Hushh harness midnight/src/node/wallet.ts at commit 451c67c, typed strictly). The genesis-funded dev
// wallet pays DUST fees, deposits the NIGHT the buyer "pays" with, and receives the merchant's claims.
//
// Versions are the Ledger 9.1 tuple this package is pinned to (Midnight.js 5.0.2, wallet-sdk-facade 5.0.1,
// ledger-v9 1.0.2); see package.json devDependencies and docs/spikes/hushh-spike.md.
//
// TESTNET ONLY: network id `undeployed` (local dev chain); nothing here can target mainnet.
import { Buffer } from 'node:buffer';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { unshieldedToken } from '@midnightntwrk/ledger-v9';
import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';
import { levelPrivateStateProvider } from '@midnightntwrk/midnight-js-level-private-state-provider';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import {
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
  type MidnightProviders,
} from '@midnightntwrk/midnight-js-types';
import { InMemoryTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk-abstractions';
import { MidnightBech32m, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { DustWallet } from '@midnightntwrk/wallet-sdk-dust-wallet';
import { WalletEntrySchema, WalletFacade } from '@midnightntwrk/wallet-sdk-facade';
import { WalletSeeds } from '@midnightntwrk/wallet-sdk-hd';
import { ShieldedWallet } from '@midnightntwrk/wallet-sdk-shielded';
import {
  PublicKey,
  UnshieldedWallet,
  createKeystore,
} from '@midnightntwrk/wallet-sdk-unshielded-wallet';
import * as Rx from 'rxjs';
import { WebSocket } from 'ws';

// The wallet SDK's indexer client needs a WebSocket implementation for GraphQL subscriptions; use `ws`
// like upstream (Node's built-in global is not what graphql-ws was validated against in this tuple).
Object.assign(globalThis, { WebSocket });

/**
 * DEV-ONLY. The midnight-node `dev` preset funds this well-known seed at genesis (upstream .env.example
 * WALLET_SEED). It is public knowledge, controls nothing outside a throwaway localnet, and must never be
 * used on preview/preprod/mainnet. Override with HUSHH_E2E_SEED (64 hex) for a different local wallet.
 */
export const GENESIS_DEV_SEED = '0000000000000000000000000000000000000000000000000000000000000001';

export const LOCALNET = {
  networkId: 'undeployed',
  indexer: process.env.HUSHH_INDEXER_URL ?? 'http://127.0.0.1:8088/api/v4/graphql',
  indexerWS: process.env.HUSHH_INDEXER_WS_URL ?? 'ws://127.0.0.1:8088/api/v4/graphql/ws',
  node: process.env.HUSHH_E2E_NODE_URL ?? 'http://127.0.0.1:9944',
  proofServer: process.env.HUSHH_E2E_PROOF_SERVER_URL ?? 'http://127.0.0.1:6300',
} as const;

const here = path.dirname(fileURLToPath(import.meta.url));
export const packageRoot = path.resolve(here, '..');
/** scripts/compile.mjs output (Compact 0.36.1): <managed>/<contract>/{contract,zkir,keys}. */
export const managedPath = path.join(packageRoot, 'src', 'managed');
export const vaultZkPath = path.join(managedPath, 'hushh_vault');
export const registryZkPath = path.join(managedPath, 'night_registry');

export async function createWallet(seedHex: string) {
  if (!/^[0-9a-f]{64}$/i.test(seedHex)) throw new Error('wallet seed must be 32 bytes of hex');
  // WalletSeeds derives account 0 / index 0 for Zswap, NightExternal and Dust: the keys the localnet
  // genesis funds.
  const seeds = WalletSeeds.fromMasterSeed(Buffer.from(seedHex, 'hex'));
  const networkId = LOCALNET.networkId;
  const unshieldedKeystore = createKeystore(
    { kind: 'schnorr', secret: seeds.unshielded },
    networkId,
  );
  const feeBlocksMargin = Number(process.env.HUSHH_E2E_FEE_BLOCKS_MARGIN ?? '100');

  const wallet = await WalletFacade.init({
    configuration: {
      networkId,
      indexerClientConnection: {
        indexerHttpUrl: LOCALNET.indexer,
        indexerWsUrl: LOCALNET.indexerWS,
      },
      provingServerUrl: new URL(LOCALNET.proofServer),
      relayURL: new URL(LOCALNET.node.replace(/^http/, 'ws')),
      costParameters: { feeBlocksMargin },
      txHistoryStorage: new InMemoryTransactionHistoryStorage(WalletEntrySchema),
    },
    shielded: (config) => ShieldedWallet(config).startWithSeed(seeds.shielded),
    unshielded: (config) =>
      UnshieldedWallet(config).startWithPublicKey(PublicKey.fromKeyStore(unshieldedKeystore)),
    dust: (config) => DustWallet(config).startWithSeed(seeds.dust),
  });
  await wallet.start(seeds);
  return { wallet, seeds, unshieldedKeystore };
}

export type WalletContext = Awaited<ReturnType<typeof createWallet>>;

export async function syncWallet(ctx: WalletContext, onTick?: () => void): Promise<void> {
  await Rx.firstValueFrom(
    ctx.wallet.state().pipe(
      Rx.throttleTime(5_000),
      Rx.tap(() => onTick?.()),
      Rx.filter((state) => state.isSynced === true),
    ),
  );
}

/** midnight-js providers for one contract's ZK assets (keys + zkir under `contractZkPath`). */
export async function createProviders(
  ctx: WalletContext,
  contractZkPath: string,
): Promise<MidnightProviders> {
  const { wallet, unshieldedKeystore } = ctx;
  const state = await wallet.waitForSyncedState();
  const signSegment = (payload: Uint8Array) =>
    Promise.resolve(unshieldedKeystore.signData(payload));

  // midnight-js hands transactions over as era-tagged handles; the facade adopts the bytes at the
  // protocol version it is acting at.
  const walletProvider = createLedger9WalletProvider({
    getCoinPublicKey: () => state.shielded.coinPublicKey.toHexString(),
    getEncryptionPublicKey: () => state.shielded.encryptionPublicKey.toHexString(),
    async balanceTx(tx, ttl) {
      const recipe = await wallet.balanceUnboundTransaction(
        wallet.adoptTransaction(tx.serialize(), 'Unbound'),
        { ttl: ttl ?? new Date(Date.now() + 30 * 60 * 1000) },
      );
      return wallet.finalizeRecipe(await wallet.signRecipe(recipe, signSegment));
    },
  });
  const midnightProvider = createLedger9MidnightProvider((tx) =>
    wallet.submitTransaction(wallet.adoptTransaction(tx.serialize(), 'Finalized')),
  );
  const zkConfigProvider = new NodeZkConfigProvider<string>(contractZkPath);

  return {
    privateStateProvider: levelPrivateStateProvider({
      // Throwaway store under the package dir (gitignored). The password is NOT a secret: the Hushh
      // witnesses never persist private state (secrets live in per-call holders), this only satisfies
      // the provider's password policy.
      midnightDbName: 'midnight-level-db',
      privateStateStoreName: `veilcommerce-hushh-e2e-${path.basename(contractZkPath)}`,
      privateStoragePasswordProvider: () => 'VeilCommerce!Localnet-E2E-42',
      accountId: state.shielded.encryptionPublicKey.toHexString().slice(0, 16),
    }),
    publicDataProvider: indexerPublicDataProvider({
      queryURL: LOCALNET.indexer,
      subscriptionURL: LOCALNET.indexerWS,
    }),
    zkConfigProvider,
    proofProvider: httpClientProofProvider({ url: LOCALNET.proofServer, zkConfigProvider }),
    walletProvider,
    midnightProvider,
    config: { networkId: LOCALNET.networkId, ttlSeconds: 30 * 60 },
  };
}

/**
 * The wallet's 32-byte unshielded address as the vault's `claim(recipient: UserAddress)` expects it:
 * decoded from the Bech32m address (upstream note: the raw verifying key is NOT the address).
 */
export function userAddressBytes(ctx: WalletContext): Uint8Array {
  const bech32 = ctx.unshieldedKeystore.getBech32Address().asString();
  return new Uint8Array(
    MidnightBech32m.parse(bech32).decode(UnshieldedAddress, LOCALNET.networkId).data,
  );
}

export function userAddressBech32(ctx: WalletContext): string {
  return ctx.unshieldedKeystore.getBech32Address().asString();
}

/** Unshielded NIGHT balance (base units, 6 dp) from the wallet's latest synced state. */
export async function nightBalance(ctx: WalletContext): Promise<bigint> {
  const state = await ctx.wallet.waitForSyncedState();
  return state.unshielded.balances[unshieldedToken().raw] ?? 0n;
}

/** Poll `nightBalance` until it differs from `before` (claims land a block or two after submission). */
export async function waitForBalanceChange(
  ctx: WalletContext,
  before: bigint,
  timeoutMs = 120_000,
): Promise<bigint> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const now = await nightBalance(ctx);
    if (now !== before) return now;
    await Rx.firstValueFrom(Rx.timer(1_000));
  }
  throw new Error(`wallet NIGHT balance did not change within ${timeoutMs / 1000}s`);
}
