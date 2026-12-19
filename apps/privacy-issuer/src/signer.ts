/**
 * Issuer signing boundary (plan section 7).
 *
 * The signer is the only component that ever touches issuer key material, and it runs only inside
 * this isolated service. The API and worker never see keys; they call the issuer over the
 * internal network with ids, and the issuer loads the commitment it must attest from the
 * database and signs/submits.
 *
 * Operational policy this interface is designed around (plan section 7, "Implementation spike /
 * blockers" and section 9):
 *
 * KEY ISOLATION
 *   - `ISSUER_SECRET_REF` is an opaque pointer into secret storage (vault path, KMS key id). The
 *     process resolves it at start-up through the secret backend; the material lives only in
 *     process memory of this service. It is never written to env files, logs, HTTP responses,
 *     the database, or the queue. `describe()` returns the *redacted* reference only.
 *   - The issuer wallet (pays fees, signs issue/revoke) is distinct from any buyer browser wallet
 *     and from merchant settlement wallets. It holds test-network funds only; mainnet is refused
 *     at configuration time (`env.ts`).
 *   - Network exposure is loopback/private only, plus a shared-secret header for API calls
 *     (`internal-auth.ts`); a compromised web tier still cannot drive issuance without the token.
 *
 * ROTATION
 *   - Rotation = deploy a new secret reference, run the contract's issuer-rotation circuit so the
 *     new key is authorised, then revoke authorisation of the old key. During the overlap window
 *     both keys may verify but only the new key signs. Credentials issued under the old key stay
 *     valid: validity is a property of the commitment set, not of the signing key.
 *   - `describe().keyRef` lets operators confirm which reference is live after a rotation without
 *     revealing it.
 *
 * RETRY CAPS
 *   - Chain submission is at-most-once per `issuanceId` from the issuer's point of view and
 *     at-least-once from the worker's. The worker (apps/worker) retries on a capped exponential
 *     curve (8 attempts, 5 s -> 10 min) and parks afterwards for an operator; the issuer itself
 *     never loops. Repeated signing failures are alerted (plan section 9).
 *
 * RECONCILE BY COMMITMENT BEFORE RESUBMITTING
 *   - A timeout between "transaction sent" and "confirmed" leaves the outcome unknown. Before any
 *     resubmission the caller MUST call `findByCommitment()`; only `absent` permits a new
 *     `issue()`. The contract does not reject duplicate commitments (its `issue()` only appends to
 *     the entitlements tree), so a double-submit would add a second leaf: the guard is this
 *     reconcile step plus the unique constraint on `privacy_credentials`, not the contract.
 *     `ChainIssuerSigner` and `MidnightSimulationSigner` both refuse a second `issue()` themselves.
 *
 * `NotConfiguredSigner` was the only implementation in M0. M5 (docs/M5_DESIGN.md) adds
 * `MidnightSimulationSigner` (`./midnight-simulation-signer.js`), which runs the real compiled
 * purchase-entitlement contract through an in-process compact-runtime simulation - no proof
 * server, node, indexer or real deployment. `NotConfiguredSigner` stays the fallback for every
 * `ISSUER_SECRET_REF` scheme the simulation signer cannot use (`./secret-resolver.js`) and for an
 * unset reference entirely, so a misrouted request still fails loudly instead of silently
 * "succeeding" against nothing.
 */

export type IssuerStatus =
  /** No key material loaded; every operation throws. M0 state. */
  | 'not_configured'
  /** Key resolved, contract address known, chain reachable. */
  | 'ready'
  /** Key resolved but indexer/node/proof server unreachable; reads may work, writes refused. */
  | 'degraded'
  /** Operator lock (e.g. suspected compromise); refuses writes until cleared. */
  | 'locked';

export interface IssuanceRequest {
  readonly storeId: string;
  readonly credentialId: string;
  /** Opaque commitment supplied by the buyer's client; never an email, SKU or amount. */
  readonly commitment: string;
  /** Unique per credential; duplicates are refused by the signer and the database, not the contract. */
  readonly issuanceId: string;
}

export interface RevocationRequest {
  readonly storeId: string;
  readonly credentialId: string;
  readonly commitment: string;
  readonly reason: 'refund_confirmed' | 'chargeback_confirmed' | 'operator_action';
}

export interface SubmissionReceipt {
  readonly txId: string;
  readonly networkId: string;
  readonly contractAddress: string;
  readonly submittedAt: Date;
}

export type CommitmentState =
  | { readonly state: 'absent' }
  | { readonly state: 'issued'; readonly txId: string | undefined }
  | { readonly state: 'revoked'; readonly txId: string | undefined }
  /** Indexer unreachable or lagging; the caller must NOT resubmit on this answer. */
  | { readonly state: 'unknown'; readonly reason: string };

export interface IssuerDescription {
  readonly status: IssuerStatus;
  readonly networkId: string;
  readonly contractAddress: string | null;
  /** Redacted secret reference (see `redactKeyRef`). Never the resolved key. */
  readonly keyRef: string;
  readonly implementation: string;
}

export interface IssuerSigner {
  readonly status: IssuerStatus;
  describe(): IssuerDescription;
  issue(request: IssuanceRequest): Promise<SubmissionReceipt>;
  revoke(request: RevocationRequest): Promise<SubmissionReceipt>;
  /** Reconciliation primitive: what does the ledger currently say about this commitment? */
  findByCommitment(commitment: string): Promise<CommitmentState>;
}

export class IssuerNotConfiguredError extends Error {
  override readonly name = 'IssuerNotConfiguredError';
  readonly operation: string;
  constructor(operation: string, detail: string) {
    super(`issuer signer is not configured: cannot ${operation}. ${detail}`);
    this.operation = operation;
  }
}

export interface NotConfiguredSignerOptions {
  readonly networkId: string;
  readonly contractAddress?: string | null | undefined;
  /** Already-redacted reference; pass `redactKeyRef(env.ISSUER_SECRET_REF)`. */
  readonly redactedKeyRef: string;
  /**
   * Why this signer is not_configured. Defaults to the M0 "nothing is implemented yet" reason;
   * M5's `resolveSigner` (`./app.js`) passes a more specific one for a reference whose scheme has
   * no secret-backend integration (`./secret-resolver.js`'s `UnsupportedSecretBackendError`).
   */
  readonly reason?: string | undefined;
}

const DEFAULT_REASON =
  'no key material is loaded and no chain client exists for this ISSUER_SECRET_REF';

/**
 * Fallback signer for any `ISSUER_SECRET_REF` this build cannot resolve into real key material
 * (unset entirely, or a scheme `./secret-resolver.js` does not implement). Reports
 * `not_configured` and throws a clear error on every operation, so a misrouted request can never
 * silently "succeed".
 */
export class NotConfiguredSigner implements IssuerSigner {
  readonly status: IssuerStatus = 'not_configured';
  private readonly options: NotConfiguredSignerOptions;

  constructor(options: NotConfiguredSignerOptions) {
    this.options = options;
  }

  private get reason(): string {
    return this.options.reason ?? DEFAULT_REASON;
  }

  describe(): IssuerDescription {
    return {
      status: this.status,
      networkId: this.options.networkId,
      contractAddress: this.options.contractAddress ?? null,
      keyRef: this.options.redactedKeyRef,
      implementation:
        this.options.reason === undefined
          ? 'NotConfiguredSigner (M0 placeholder, no keys, no chain calls)'
          : `NotConfiguredSigner (${this.options.reason})`,
    };
  }

  async issue(_request: IssuanceRequest): Promise<SubmissionReceipt> {
    throw new IssuerNotConfiguredError('issue a credential', this.reason);
  }

  async revoke(_request: RevocationRequest): Promise<SubmissionReceipt> {
    throw new IssuerNotConfiguredError('revoke a credential', this.reason);
  }

  async findByCommitment(_commitment: string): Promise<CommitmentState> {
    throw new IssuerNotConfiguredError('look up a commitment', this.reason);
  }
}
