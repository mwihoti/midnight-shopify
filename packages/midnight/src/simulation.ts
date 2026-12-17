/**
 * In-process simulation backend for the purchase-entitlement contract (M5, plan section 7).
 *
 * Runs the real compiled circuits through @midnight-ntwrk/compact-runtime - no proof server, node
 * or indexer involved - the same mechanism contracts/purchase-entitlement's own test harness uses
 * (test/sim.ts), narrowed to the one concrete contract this service needs and kept alive for the
 * lifetime of a single process instead of a single test.
 *
 * This is NOT a deployment. Ledger state lives only in this process's memory and is lost on
 * restart; there is no indexer, no chain, no other party who can observe or verify any of it. It
 * exists so apps/privacy-issuer has a real (not mocked) contract to run issue/revoke/query against
 * while a local devnet is infeasible (host memory pressure) and no Preview-network deployment has
 * been attempted yet - both documented in docs/M5_DESIGN.md and docs/spikes/midnight-spike.md.
 * Upgrading to a real deployment means swapping what sits behind {@link PurchaseEntitlementSimulation}
 * without touching apps/privacy-issuer's `IssuerSigner` implementation.
 */
import {
  type ChargedState,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress,
} from '@midnight-ntwrk/compact-runtime';
import {
  Contract,
  emptyPrivateState,
  ledger,
  pureCircuits,
  witnesses,
  type Ledger,
  type PurchaseEntitlementPrivateState,
} from '@veilcommerce/contracts-purchase-entitlement';

/** Coin public key used for every simulated call; off-chain, so any constant value is fine. */
const SIM_COIN_PUBLIC_KEY = '00'.repeat(32);

export type CommitmentLedgerState = 'absent' | 'issued' | 'revoked';

/**
 * One simulated deployment of purchase-entitlement, constructed with a real issuer secret key.
 * Every public method is one simulated transaction: it moves the in-memory ledger forward or
 * throws (a failed `assert`) and leaves it unchanged.
 */
export class PurchaseEntitlementSimulation {
  private readonly contract: Contract<PurchaseEntitlementPrivateState>;
  private state: ChargedState;
  private privateState: PurchaseEntitlementPrivateState;
  readonly contractAddress: string;

  private constructor(
    contract: Contract<PurchaseEntitlementPrivateState>,
    state: ChargedState,
    privateState: PurchaseEntitlementPrivateState,
    contractAddress: string,
  ) {
    this.contract = contract;
    this.state = state;
    this.privateState = privateState;
    this.contractAddress = contractAddress;
  }

  /** Deploys a fresh simulation with `issuerSecretKey` as the only authorised issuer. */
  static async deploy(issuerSecretKey: Uint8Array): Promise<PurchaseEntitlementSimulation> {
    const contract = new Contract<PurchaseEntitlementPrivateState>(witnesses);
    const privateState = emptyPrivateState({ issuerSecretKey });
    const issuerPk = pureCircuits.deriveIssuerPk(issuerSecretKey);
    const result = await contract.initialState(
      createConstructorContext(privateState, SIM_COIN_PUBLIC_KEY),
      issuerPk,
    );
    return new PurchaseEntitlementSimulation(
      contract,
      result.currentContractState.data,
      result.currentPrivateState,
      sampleContractAddress(),
    );
  }

  /** Builds the per-call context against the simulation's current state. */
  private context(circuitId: 'issue' | 'revoke' | 'rotateIssuer') {
    return createCircuitContext<PurchaseEntitlementPrivateState>({
      circuitId,
      contractAddress: this.contractAddress,
      coinPublicKeyOrZswapState: SIM_COIN_PUBLIC_KEY,
      contractState: this.state,
      privateState: this.privateState,
    });
  }

  /** Advances the simulation's state from one circuit call's result. */
  private advance(out: {
    context: {
      callContext: {
        currentQueryContext: { state: ChargedState };
        currentPrivateState?: PurchaseEntitlementPrivateState;
      };
    };
  }): void {
    this.state = out.context.callContext.currentQueryContext.state;
    if (out.context.callContext.currentPrivateState !== undefined) {
      this.privateState = out.context.callContext.currentPrivateState;
    }
  }

  /** Issues (inserts into the entitlements tree) the given opaque commitment. */
  async issue(commitment: Uint8Array): Promise<void> {
    this.advance(await this.contract.impureCircuits.issue(this.context('issue'), commitment));
  }

  /** Revokes the given commitment (records its handle; does not remove the tree leaf). */
  async revoke(commitment: Uint8Array): Promise<void> {
    this.advance(await this.contract.impureCircuits.revoke(this.context('revoke'), commitment));
  }

  /** Rotates the authorised issuer key; must be called while the CURRENT key is still loaded. */
  async rotateIssuer(newIssuerPk: Uint8Array): Promise<void> {
    this.advance(
      await this.contract.impureCircuits.rotateIssuer(this.context('rotateIssuer'), newIssuerPk),
    );
  }

  /** The decoded public ledger, as an indexer would show it. */
  ledger(): Ledger {
    return ledger(this.state);
  }

  /**
   * What the ledger currently says about a commitment: not a member of the entitlements tree
   * (`absent`), a member whose revocation handle has not been recorded (`issued`), or a member
   * whose handle IS recorded (`revoked`). Pure read; never changes state.
   */
  findByCommitment(commitment: Uint8Array): CommitmentLedgerState {
    const l = this.ledger();
    if (l.entitlements.findPathForLeaf(commitment) === undefined) {
      return 'absent';
    }
    const handle = pureCircuits.revocationHandle(commitment);
    return l.revokedHandles.member(handle) ? 'revoked' : 'issued';
  }
}
