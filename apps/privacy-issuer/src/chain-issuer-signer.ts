/**
 * `IssuerSigner` that submits `issue()` and `revoke()` to a real purchase-entitlement contract
 * through `@veilcommerce/midnight/chain` (Midnight.js 6, wallet-sdk 2.0.1). Selected by `app.ts`
 * only when `ISSUER_SECRET_REF` is a `local-dev://` reference and both `MIDNIGHT_CONTRACT_ADDRESS`
 * and `MIDNIGHT_WALLET_SEED_REF` are configured.
 *
 * Every mutating call reconciles against the ledger first and refuses to submit unless the
 * commitment is in the state that call requires. An indexer error is reported as `unknown` and
 * never leads to a submission.
 */
import {
  PurchaseEntitlementIssuerChain,
  buildChainProviders,
  buildSeedWallet,
  type ChainTransaction,
  type CommitmentStatus,
  type SeedWallet,
} from '@veilcommerce/midnight/chain';
import type { MidnightEndpoints } from '@veilcommerce/midnight';
import { AppError } from '@veilcommerce/shared';

import { parseCommitmentHex } from './midnight-simulation-signer.js';
import type {
  CommitmentState,
  IssuanceRequest,
  IssuerDescription,
  IssuerSigner,
  IssuerStatus,
  RevocationRequest,
  SubmissionReceipt,
} from './signer.js';

export interface ChainIssuerSignerOptions {
  readonly networkId: string;
  readonly redactedKeyRef: string;
  readonly endpoints: MidnightEndpoints;
  readonly contractAddress: string;
  readonly issuerSecretKey: Uint8Array;
  readonly walletSeed: Uint8Array;
  readonly privateStatePassword: string;
}

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

export class ChainIssuerSigner implements IssuerSigner {
  readonly status: IssuerStatus = 'ready';

  constructor(
    private readonly chain: PurchaseEntitlementIssuerChain,
    private readonly wallet: SeedWallet,
    private readonly options: ChainIssuerSignerOptions,
  ) {}

  static async connect(options: ChainIssuerSignerOptions): Promise<ChainIssuerSigner> {
    const wallet = await buildSeedWallet({
      endpoints: options.endpoints,
      seedHex: toHex(options.walletSeed),
    });
    await wallet.start();
    await wallet.waitUntilSynced();
    const providers = buildChainProviders({
      endpoints: options.endpoints,
      wallet,
      privateStateStoreName: `privacy-issuer-${options.networkId}`,
      privateStatePassword: options.privateStatePassword,
    });
    const chain = await PurchaseEntitlementIssuerChain.connect({
      endpoints: options.endpoints,
      providers,
      issuerSecretKey: options.issuerSecretKey,
      contractAddress: options.contractAddress,
    });
    return new ChainIssuerSigner(chain, wallet, options);
  }

  describe(): IssuerDescription {
    return {
      status: this.status,
      networkId: this.options.networkId,
      contractAddress: this.options.contractAddress,
      keyRef: this.options.redactedKeyRef,
      implementation:
        'ChainIssuerSigner (Midnight.js 6 submission through @veilcommerce/midnight/chain; reconciles the ledger before every write)',
    };
  }

  async issue(request: IssuanceRequest): Promise<SubmissionReceipt> {
    const commitment = this.commitmentHex(request.commitment);
    const current = await this.lookup(commitment);
    if (current.state !== 'absent') {
      throw new AppError(
        'CONFLICT',
        `commitment is already ${current.state}; refusing to issue it again`,
      );
    }
    const tx = await this.chain.issue(commitment);
    return this.receipt(tx);
  }

  async revoke(request: RevocationRequest): Promise<SubmissionReceipt> {
    const commitment = this.commitmentHex(request.commitment);
    const current = await this.lookup(commitment);
    if (current.state === 'absent') {
      throw new AppError('CONFLICT', 'commitment was never issued; nothing to revoke');
    }
    if (current.state === 'revoked') {
      throw new AppError('CONFLICT', 'commitment is already revoked');
    }
    const tx = await this.chain.revoke(commitment);
    return this.receipt(tx);
  }

  async findByCommitment(commitment: string): Promise<CommitmentState> {
    return this.lookup(this.commitmentHex(commitment));
  }

  private commitmentHex(value: string): string {
    return toHex(parseCommitmentHex(value));
  }

  private async lookup(commitment: string): Promise<CommitmentState> {
    let status: CommitmentStatus;
    try {
      status = await this.chain.findByCommitment(commitment);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new AppError('UPSTREAM_UNAVAILABLE', `could not read the ledger: ${reason}`);
    }
    return status === 'absent' ? { state: 'absent' } : { state: status, txId: undefined };
  }

  private receipt(tx: ChainTransaction): SubmissionReceipt {
    return {
      txId: tx.txId,
      networkId: this.options.networkId,
      contractAddress: this.options.contractAddress,
      submittedAt: new Date(),
    };
  }
}
