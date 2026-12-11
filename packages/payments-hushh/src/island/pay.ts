// The deposit itself: connect the midnight-js handle to the vault at the invoice's address and call
// `deposit(commitment, amount, ct)` with what `buildDepositCall` returns (server-chosen rho, re-verified).
// Loaded lazily by mount.ts so the DOM state machine can be tested without the midnight-js graph.
import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';
import { findDeployedContract } from '@midnightntwrk/midnight-js-contracts';
import type { MidnightProviders } from '@midnightntwrk/midnight-js-types';

import { compiledVault } from '../../vendor/hushh-sdk/src/compiled.js';
import type { SealedNote } from '../../vendor/hushh-sdk/src/notes.js';
import { holder, type NoteSecret } from '../../vendor/hushh-sdk/src/witnesses.js';
import { assertNetworkAllowed, buildDepositCall } from '../client/deposit.js';
import type { HushhPayInstructions } from '../common/pay-instructions.js';
import {
  buildVaultProviders,
  indexerFromConfiguration,
  zkAssetsUrl,
  VAULT_ZK_DIR,
  type IndexerEndpoints,
  type ProofBackend,
} from './providers.js';
import type { PayStep } from './text.js';

export interface DepositExecution {
  readonly api: ConnectedAPI;
  readonly instructions: HushhPayInstructions;
  readonly zkAssetsBase: string;
  readonly origin: string;
  readonly indexer?: IndexerEndpoints | undefined;
  readonly proofBackend: ProofBackend;
  readonly onStep: (step: PayStep) => void;
}

export interface DepositReceipt {
  readonly txId: string;
}

export type DepositExecutor = (execution: DepositExecution) => Promise<DepositReceipt>;

/** Private state id for the buyer side; the vault keeps nothing there (see providers.ts). */
const BUYER_PRIVATE_STATE_ID = 'hushh-vault-buyer';

/** The one circuit the buyer calls; the generated contract type is loosely typed, so narrow the handle. */
interface VaultDepositHandle {
  readonly callTx: {
    deposit(
      commitment: bigint,
      amount: bigint,
      ct: SealedNote,
    ): Promise<{ public: { txId?: string; transactionHash?: string } }>;
  };
}

type FindDeployed = (providers: MidnightProviders, options: unknown) => Promise<unknown>;

export const executeDeposit: DepositExecutor = async (x) => {
  const ins = x.instructions;
  // Defensive: the wallet was checked at connect time, but the buyer may have switched networks since.
  const cfg = await x.api.getConfiguration();
  assertNetworkAllowed(cfg.networkId, ins.networkId);
  const indexer = indexerFromConfiguration(cfg, x.indexer);

  const providers = await buildVaultProviders(x.api, {
    networkId: ins.networkId,
    zkAssetsBase: x.zkAssetsBase,
    origin: x.origin,
    indexer,
    proofBackend: x.proofBackend,
    onStep: x.onStep,
  });

  // Same options as the vendored client's deployOrFind. The assets path is informational for a
  // FetchZkConfigProvider setup (the provider above already knows the URL).
  const compiled: unknown = compiledVault(
    holder<NoteSecret>(),
    zkAssetsUrl(x.zkAssetsBase, VAULT_ZK_DIR, x.origin),
  );
  const found = (await (findDeployedContract as unknown as FindDeployed)(providers, {
    contractAddress: ins.vaultAddress,
    compiledContract: compiled,
    privateStateId: BUYER_PRIVATE_STATE_ID,
    initialPrivateState: {},
  })) as VaultDepositHandle;

  x.onStep('sealing');
  const call = buildDepositCall(ins);
  const result = await found.callTx.deposit(call.commitment, call.amount, call.ct);
  const txId = result.public.txId ?? result.public.transactionHash;
  if (!txId) throw new Error('the deposit call returned without a transaction id');
  return { txId };
};
