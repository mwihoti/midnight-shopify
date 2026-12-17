/**
 * `IssuerSigner` backed by the in-process purchase-entitlement simulation (M5, docs/M5_DESIGN.md).
 * Deploys ONE simulated contract at construction time and keeps it alive for the life of this
 * process - see `@veilcommerce/midnight`'s `simulation.ts` header for exactly what that is and is
 * not (no proof server, node or indexer; ledger state lives only in process memory and is lost on
 * restart). This is the only real (not `NotConfiguredSigner`) implementation that exists so far;
 * it is selected only when `ISSUER_SECRET_REF` resolves through the `local-dev://` scheme
 * (`./secret-resolver.js`) - any other scheme stays `not_configured` until a real secret backend
 * is wired.
 */
import { PurchaseEntitlementSimulation } from '@veilcommerce/midnight';
import { AppError } from '@veilcommerce/shared';

import type {
  CommitmentState,
  IssuanceRequest,
  IssuerDescription,
  IssuerSigner,
  IssuerStatus,
  RevocationRequest,
  SubmissionReceipt,
} from './signer.js';

const COMMITMENT_HEX = /^(?:0x)?[0-9a-f]{64}$/i;

/** Commitments cross the wire as 32-byte hex (never the holder secret that opens one). */
export function parseCommitmentHex(value: string): Uint8Array {
  if (!COMMITMENT_HEX.test(value)) {
    throw new AppError('BAD_REQUEST', 'commitment must be a 32-byte (64 hex character) string');
  }
  const hex = value.startsWith('0x') || value.startsWith('0X') ? value.slice(2) : value;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export interface MidnightSimulationSignerOptions {
  readonly networkId: string;
  readonly redactedKeyRef: string;
}

export class MidnightSimulationSigner implements IssuerSigner {
  readonly status: IssuerStatus = 'ready';

  private constructor(
    private readonly sim: PurchaseEntitlementSimulation,
    private readonly options: MidnightSimulationSignerOptions,
  ) {}

  static async create(
    issuerSecretKey: Uint8Array,
    options: MidnightSimulationSignerOptions,
  ): Promise<MidnightSimulationSigner> {
    const sim = await PurchaseEntitlementSimulation.deploy(issuerSecretKey);
    return new MidnightSimulationSigner(sim, options);
  }

  describe(): IssuerDescription {
    return {
      status: this.status,
      networkId: this.options.networkId,
      contractAddress: this.sim.contractAddress,
      keyRef: this.options.redactedKeyRef,
      implementation:
        'MidnightSimulationSigner (M5: @midnight-ntwrk/compact-runtime in-process simulation - ' +
        'no proof server, node, indexer or real deployment; see @veilcommerce/midnight/simulation.ts)',
    };
  }

  async issue(request: IssuanceRequest): Promise<SubmissionReceipt> {
    await this.sim.issue(parseCommitmentHex(request.commitment));
    return this.receipt(`sim-issue-${request.issuanceId}`);
  }

  async revoke(request: RevocationRequest): Promise<SubmissionReceipt> {
    await this.sim.revoke(parseCommitmentHex(request.commitment));
    return this.receipt(`sim-revoke-${request.credentialId}`);
  }

  async findByCommitment(commitment: string): Promise<CommitmentState> {
    const state = this.sim.findByCommitment(parseCommitmentHex(commitment));
    if (state === 'absent') {
      return { state: 'absent' };
    }
    // The simulation does not keep a per-commitment transaction log (docs/M5_DESIGN.md §4): it
    // can say WHETHER a commitment is issued/revoked, not under which synthesised txId that
    // happened - honestly `undefined`, never a fabricated value.
    return { state, txId: undefined };
  }

  private receipt(txId: string): SubmissionReceipt {
    return {
      txId,
      networkId: this.options.networkId,
      contractAddress: this.sim.contractAddress,
      submittedAt: new Date(),
    };
  }
}
