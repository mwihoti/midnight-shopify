import { deployContract, submitCallTx } from '@midnightntwrk/midnight-js-contracts';

import {
  CompiledPurchaseEntitlement,
  type Ledger,
  emptyPrivateState,
  pureCircuits,
} from '@veilcommerce/contracts-purchase-entitlement';

import type { MidnightEndpoints } from '../index.js';
import { hexToBytes } from '../credential.js';
import { readLedgerState } from './state.js';
import type { ChainProviders } from './providers.js';

export const ISSUER_PRIVATE_STATE_ID = 'purchaseEntitlementIssuer';

const WAIT_TIMEOUT_MS = 240_000;
const WAIT_INTERVAL_MS = 3_000;

export type CommitmentStatus = 'absent' | 'issued' | 'revoked';

export interface ChainTransaction {
  readonly txId: string;
  readonly blockHeight: number;
}

export interface IssuerChainOptions {
  readonly endpoints: MidnightEndpoints;
  readonly providers: ChainProviders;
  readonly issuerSecretKey: Uint8Array;
}

export class PurchaseEntitlementIssuerChain {
  private constructor(
    private readonly options: IssuerChainOptions,
    readonly contractAddress: string,
  ) {}

  static async deploy(options: IssuerChainOptions): Promise<{
    readonly contractAddress: string;
    readonly deployTx: ChainTransaction;
  }> {
    const deployed = await deployContract(options.providers, {
      compiledContract: CompiledPurchaseEntitlement,
      privateStateId: ISSUER_PRIVATE_STATE_ID,
      initialPrivateState: emptyPrivateState({ issuerSecretKey: options.issuerSecretKey }),
      args: [pureCircuits.deriveIssuerPk(options.issuerSecretKey)],
    });
    const pub = deployed.deployTxData.public;
    return {
      contractAddress: pub.contractAddress,
      deployTx: { txId: pub.txId, blockHeight: Number(pub.blockHeight) },
    };
  }

  static async connect(
    options: IssuerChainOptions & { readonly contractAddress: string },
  ): Promise<PurchaseEntitlementIssuerChain> {
    await options.providers.privateStateProvider
      .forContract(options.contractAddress)
      .set(
        ISSUER_PRIVATE_STATE_ID,
        emptyPrivateState({ issuerSecretKey: options.issuerSecretKey }),
      );
    return new PurchaseEntitlementIssuerChain(options, options.contractAddress);
  }

  async readState(): Promise<Ledger> {
    return readLedgerState(this.options.endpoints, this.contractAddress);
  }

  async findByCommitment(commitmentHex: string): Promise<CommitmentStatus> {
    return statusOf(await this.readState(), hexToBytes(commitmentHex));
  }

  async issue(commitmentHex: string): Promise<ChainTransaction> {
    const commitment = hexToBytes(commitmentHex);
    const tx = await this.call('issue', [commitment]);
    await this.waitForLedger(
      (state) => state.entitlements.findPathForLeaf(commitment) !== undefined,
    );
    return tx;
  }

  async revoke(commitmentHex: string): Promise<ChainTransaction> {
    const commitment = hexToBytes(commitmentHex);
    const tx = await this.call('revoke', [commitment]);
    const handle = pureCircuits.revocationHandle(commitment);
    await this.waitForLedger((state) => state.revokedHandles.member(handle));
    return tx;
  }

  private async call(circuitId: 'issue' | 'revoke', args: [Uint8Array]): Promise<ChainTransaction> {
    const result = await submitCallTx(this.options.providers, {
      compiledContract: CompiledPurchaseEntitlement,
      contractAddress: this.contractAddress,
      circuitId,
      privateStateId: ISSUER_PRIVATE_STATE_ID,
      args,
    });
    return { txId: result.public.txId, blockHeight: Number(result.public.blockHeight) };
  }

  private async waitForLedger(done: (state: Ledger) => boolean): Promise<void> {
    const deadline = Date.now() + WAIT_TIMEOUT_MS;
    for (;;) {
      if (done(await this.readState())) return;
      if (Date.now() >= deadline) {
        throw new Error('indexer did not reflect the submitted transaction before the timeout');
      }
      await new Promise((resolve) => setTimeout(resolve, WAIT_INTERVAL_MS));
    }
  }
}

export function statusOf(state: Ledger, commitment: Uint8Array): CommitmentStatus {
  if (state.entitlements.findPathForLeaf(commitment) === undefined) return 'absent';
  return state.revokedHandles.member(pureCircuits.revocationHandle(commitment))
    ? 'revoked'
    : 'issued';
}
