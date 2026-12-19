import { Buffer } from 'node:buffer';

import {
  DefaultForkSchedule,
  DustWallet,
  HDWallet,
  InMemoryTransactionHistoryStorage,
  PublicKey,
  ProtocolVersion,
  Roles,
  ShieldedWallet,
  UnshieldedWallet,
  WalletEntrySchema,
  WalletFacade,
  WalletTransaction,
  createKeystore,
  mergeWalletEntries,
} from '@midnightntwrk/wallet-sdk';
import * as WalletLedger9 from '@midnightntwrk/wallet-sdk/ledger/v9';
import { ZswapSecretKeys, unshieldedToken } from '@midnightntwrk/midnight-js-protocol/v9';
import {
  createMidnightProviderFromHandlers,
  createWalletProviderFromHandlers,
  type NetworkId,
} from '@midnightntwrk/midnight-js-types';
import { ttlOneHour } from '@midnightntwrk/midnight-js-utils';
import { Either } from 'effect';
import * as Rx from 'rxjs';
import { WebSocket } from 'ws';

import type { MidnightEndpoints } from '../index.js';

Object.assign(globalThis, { WebSocket });

/**
 * Public dev-chain genesis seed (funded on the `undeployed` localnet only). Refused on any other network
 * by {@link assertSeedAllowed}.
 */
export const GENESIS_DEV_SEED = '0000000000000000000000000000000000000000000000000000000000000001';

const SYNC_TIMEOUT_MS = 180_000;
const DUST_FEE_BLOCKS_MARGIN = 5;

export function assertSeedAllowed(networkId: string, seedHex: string | undefined): string {
  if (seedHex === undefined || !/^[0-9a-f]{64}$/i.test(seedHex)) {
    throw new Error('wallet seed must be 32 bytes of hex');
  }
  if (networkId === 'undeployed') return seedHex;
  if (seedHex === GENESIS_DEV_SEED) {
    throw new Error('the public genesis dev seed may only be used on the undeployed network');
  }
  return seedHex;
}

type WalletRole = (typeof Roles)[keyof typeof Roles];

const deriveKey = (seed: Uint8Array, role: WalletRole): Uint8Array => {
  const result = HDWallet.fromSeed(Buffer.from(seed));
  if (result.type !== 'seedOk') throw new Error('invalid wallet seed');
  const derived = result.hdWallet.selectAccount(0).selectRole(role).deriveKeyAt(0);
  if (derived.type === 'keyOutOfBounds')
    throw new Error(`wallet key derivation failed for role ${role}`);
  return derived.key;
};

export interface WalletSeeds {
  readonly masterSeed: Uint8Array;
  readonly shielded: Uint8Array;
  readonly unshielded: Uint8Array;
  readonly dust: Uint8Array;
}

function seedsFrom(masterSeedHex: string): WalletSeeds {
  const masterSeed = Buffer.from(masterSeedHex, 'hex');
  return {
    masterSeed,
    shielded: deriveKey(masterSeed, Roles.Zswap),
    unshielded: deriveKey(masterSeed, Roles.NightExternal),
    dust: deriveKey(masterSeed, Roles.Dust),
  };
}

const wsUrlFor = (nodeUrl: string): string => nodeUrl.replace(/^http/, 'ws');

interface SerializableTransaction {
  serialize(): Uint8Array;
}

export interface SeedWallet {
  readonly facade: WalletFacade;
  readonly keystore: ReturnType<typeof createKeystore>;
  readonly walletProvider: ReturnType<typeof createWalletProviderFromHandlers>;
  readonly midnightProvider: ReturnType<typeof createMidnightProviderFromHandlers>;
  getCoinPublicKey(): string;
  getUnshieldedAddress(): string;
  start(): Promise<void>;
  waitUntilSynced(): Promise<void>;
  stop(): Promise<void>;
}

export async function buildSeedWallet(options: {
  endpoints: MidnightEndpoints;
  seedHex: string;
}): Promise<SeedWallet> {
  const networkId = options.endpoints.networkId as NetworkId;
  const seedHex = assertSeedAllowed(networkId, options.seedHex);
  const seeds = seedsFrom(seedHex);
  const keystore = createKeystore({ kind: 'schnorr', secret: seeds.unshielded }, networkId);
  const zswapKeys = ZswapSecretKeys.fromSeed(seeds.shielded);

  const config = {
    forks: DefaultForkSchedule,
    indexerClientConnection: {
      indexerHttpUrl: options.endpoints.indexerUrl,
      indexerWsUrl: options.endpoints.indexerWsUrl,
    },
    provingServerUrl: new URL(options.endpoints.proofServerUrl),
    networkId,
    relayURL: new URL(wsUrlFor(options.endpoints.nodeUrl)),
    txHistoryStorage: new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries),
    costParameters: { feeBlocksMargin: DUST_FEE_BLOCKS_MARGIN },
  };

  const shielded = ShieldedWallet(config).startWithSeed(seeds.shielded);
  const unshielded = UnshieldedWallet({
    ...config,
    txHistoryStorage: new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries),
  }).startWithPublicKey(PublicKey.fromKeyStore(keystore));
  const dust = DustWallet({
    ...config,
    costParameters: { additionalFeeOverhead: 0n, feeBlocksMargin: DUST_FEE_BLOCKS_MARGIN },
  }).startWithSeed(seeds.dust);

  const facade = await WalletFacade.init({
    configuration: config,
    shielded: () => shielded,
    unshielded: () => unshielded,
    dust: () => dust,
  });

  const activeProtocolVersion = async () =>
    (await Rx.firstValueFrom(facade.state())).activeProtocolVersion;
  const activeEpoch = async () =>
    ProtocolVersion.epochOf(await activeProtocolVersion(), DefaultForkSchedule.v9);

  const adoptUnbound = async (tx: SerializableTransaction) =>
    WalletTransaction.adopt(
      'Unbound',
      WalletLedger9.Transaction.deserialize('signature', 'proof', 'pre-binding', tx.serialize()),
      await activeProtocolVersion(),
    );

  const adoptFinalized = async (tx: SerializableTransaction) =>
    WalletTransaction.adopt(
      'Finalized',
      WalletLedger9.Transaction.deserialize('signature', 'proof', 'binding', tx.serialize()),
      await activeProtocolVersion(),
    );

  const balance = async (
    tx: SerializableTransaction,
    ttl: Date = ttlOneHour(),
  ): Promise<Uint8Array> => {
    const recipe = await facade.balanceUnboundTransaction(await adoptUnbound(tx), { ttl });
    const signed = await facade.signRecipe(recipe, (payload) => keystore.signDataAsync(payload));
    const finalized = await facade.finalizeRecipe(signed);
    const unwrapped = WalletTransaction.unwrapWithin<SerializableTransaction>(
      finalized,
      await activeEpoch(),
    );
    if (Either.isLeft(unwrapped)) throw unwrapped.left;
    return unwrapped.right.serialize();
  };

  const submit = async (tx: SerializableTransaction) =>
    facade.submitTransaction(await adoptFinalized(tx));

  const walletProvider = createWalletProviderFromHandlers({
    v8: undefined,
    v9: (tx, ttl) => balance(tx, ttl),
    getCoinPublicKey: () => zswapKeys.coinPublicKey,
    getEncryptionPublicKey: () => zswapKeys.encryptionPublicKey,
  });
  const midnightProvider = createMidnightProviderFromHandlers({
    v8: undefined,
    v9: (tx) => submit(tx),
  });

  return {
    facade,
    keystore,
    walletProvider,
    midnightProvider,
    getCoinPublicKey: () => zswapKeys.coinPublicKey,
    getUnshieldedAddress: () => keystore.getBech32Address().asString(),
    start: () => facade.start(seeds),
    waitUntilSynced: async () => {
      await Rx.firstValueFrom(
        facade.state().pipe(
          Rx.filter(
            (state) =>
              state.shielded.progress.isStrictlyComplete() &&
              state.dust.progress.isStrictlyComplete() &&
              state.unshielded.progress.isStrictlyComplete() === true &&
              state.protocol._tag === 'Settled',
          ),
          Rx.timeout({
            each: SYNC_TIMEOUT_MS,
            with: () =>
              Rx.throwError(() => new Error(`wallet sync timeout after ${SYNC_TIMEOUT_MS}ms`)),
          }),
        ),
      );
    },
    stop: () => facade.stop(),
  };
}

export async function nightBalance(wallet: SeedWallet): Promise<bigint> {
  const state = await Rx.firstValueFrom(wallet.facade.state());
  return state.unshielded.balances[unshieldedToken().raw] ?? 0n;
}

export async function dustBalance(wallet: SeedWallet): Promise<bigint> {
  const state = await Rx.firstValueFrom(wallet.facade.state());
  return state.dust.balance(new Date());
}

export async function registerNightForDust(wallet: SeedWallet): Promise<string | undefined> {
  const state = await Rx.firstValueFrom(wallet.facade.state());
  const nightRaw = unshieldedToken().raw;
  const unregistered = state.unshielded.availableCoins.filter(
    (coin) => coin.utxo.type === nightRaw && coin.meta.registeredForDustGeneration === false,
  );
  if (unregistered.length === 0) return undefined;
  const recipe = await wallet.facade.registerNightUtxosForDustGeneration(
    unregistered,
    wallet.keystore.getPublicKey(),
    (payload) => wallet.keystore.signDataAsync(payload),
  );
  const finalized = await wallet.facade.finalizeRecipe(recipe);
  return wallet.facade.submitTransaction(finalized);
}
