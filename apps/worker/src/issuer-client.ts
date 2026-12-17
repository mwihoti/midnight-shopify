/**
 * HTTP client for apps/privacy-issuer's internal `/v1/issue`, `/v1/revoke` and
 * `/v1/commitments/:commitment` routes (M5, docs/M5_DESIGN.md §3). Deliberately NOT a shared
 * import of apps/privacy-issuer's own types: the two services talk only over the internal network
 * (plan section 7), never share code, so this client's request/response shapes are the wire
 * contract, kept in sync with `apps/privacy-issuer/src/app.ts`'s route schemas by hand.
 */
import { AppError } from '@veilcommerce/shared';

export interface IssuerClientOptions {
  /** No trailing slash. */
  readonly baseUrl: string;
  readonly internalToken: string;
  readonly fetchImpl?: typeof fetch;
}

export interface IssueCredentialRequest {
  readonly storeId: string;
  readonly credentialId: string;
  readonly commitment: string;
  readonly issuanceId: string;
}

export interface RevokeCredentialRequest {
  readonly storeId: string;
  readonly credentialId: string;
  readonly commitment: string;
  readonly reason: 'refund_confirmed' | 'chargeback_confirmed' | 'operator_action';
}

export interface IssuerSubmissionReceipt {
  readonly txId: string;
  readonly networkId: string;
  readonly contractAddress: string;
  readonly submittedAt: string;
}

export type IssuerCommitmentState =
  | { readonly state: 'absent' }
  | { readonly state: 'issued'; readonly txId?: string }
  | { readonly state: 'revoked'; readonly txId?: string }
  | { readonly state: 'unknown'; readonly reason: string };

export interface IssuerInfo {
  readonly networkId: string;
  readonly contractAddress: string | null;
  readonly status: 'not_configured' | 'ready' | 'degraded' | 'locked';
}

const INTERNAL_TOKEN_HEADER = 'x-veilcommerce-internal-token';

export class IssuerClient {
  private readonly baseUrl: string;
  private readonly internalToken: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: IssuerClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.internalToken = options.internalToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async issue(request: IssueCredentialRequest): Promise<IssuerSubmissionReceipt> {
    return this.post<IssuerSubmissionReceipt>('/v1/issue', request);
  }

  async revoke(request: RevokeCredentialRequest): Promise<IssuerSubmissionReceipt> {
    return this.post<IssuerSubmissionReceipt>('/v1/revoke', request);
  }

  /**
   * Reconciliation primitive (docs/M5_DESIGN.md §4; signer.ts's "reconcile by commitment before
   * resubmitting" policy): what does the issuer currently say about this commitment?
   */
  async findByCommitment(commitment: string): Promise<IssuerCommitmentState> {
    const response = await this.fetchImpl(
      `${this.baseUrl}/v1/commitments/${encodeURIComponent(commitment)}`,
      { method: 'GET', headers: { [INTERNAL_TOKEN_HEADER]: this.internalToken } },
    );
    return this.parse<IssuerCommitmentState>(response, 'findByCommitment');
  }

  /** `networkId`/`contractAddress` for a commitment reconciled as already issued elsewhere. */
  async info(): Promise<IssuerInfo> {
    const response = await this.fetchImpl(`${this.baseUrl}/v1/issuer/info`, {
      method: 'GET',
      headers: { [INTERNAL_TOKEN_HEADER]: this.internalToken },
    });
    return this.parse<IssuerInfo>(response, 'info');
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [INTERNAL_TOKEN_HEADER]: this.internalToken,
      },
      body: JSON.stringify(body),
    });
    return this.parse<T>(response, path);
  }

  private async parse<T>(response: Response, context: string): Promise<T> {
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new AppError(
        'UPSTREAM_UNAVAILABLE',
        `privacy-issuer ${context} failed: ${response.status} ${text}`.trim(),
      );
    }
    return (await response.json()) as T;
  }
}
