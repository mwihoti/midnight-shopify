import type { CredentialDescriptor } from './state.js';
import { CREDENTIAL_TEXT } from './text.js';

export interface ChallengeDescriptor {
  readonly challengeId: string;
  readonly challenge: string;
  readonly epoch: string;
  readonly deadline: number;
  readonly scopeHex: string;
  readonly entitlementIdHex: string;
  readonly proofRecordHex: string;
  readonly contractAddress: string;
  readonly networkId: string;
}

export interface ChallengeStatus {
  readonly challengeId: string;
  readonly status: 'issued' | 'verified' | 'expired';
  readonly deadline: number;
}

/** The claim nonce (THREAT_MODEL T11): fetched, signed over and spent in one claim attempt. */
export interface ClaimChallenge {
  readonly challenge: string;
  readonly expiresAt: string;
}

export interface ClaimRequest {
  readonly commitment: string;
  readonly holderPublicKey: string;
  readonly signature: string;
  /** The server-issued one-time nonce the signature covers (`claimMessage` v2). */
  readonly challenge: string;
}

export type ApiOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly status: number; readonly message: string };

export type ClaimOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: number;
      readonly message: string;
      /**
       * The server refused the one-time claim nonce (already spent or expired), NOT the holder
       * signature. Both are 400s on the claim route; the panel must tell the buyer to simply try
       * again rather than blame their device key.
       */
      readonly staleChallenge: boolean;
    };

/**
 * The claim route's fixed nonce-refusal text (apps/api routes/v1/credentials.ts). Compared, never
 * echoed: the island still renders only its own copy.
 */
const STALE_CHALLENGE_MESSAGE = 'invalid or expired claim challenge';

function errorMessageOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const error = (body as Record<string, unknown>)['error'];
  if (typeof error !== 'object' || error === null) return undefined;
  const message = (error as Record<string, unknown>)['message'];
  return typeof message === 'string' ? message : undefined;
}

export interface CredentialApiOptions {
  readonly apiBaseUrl: string;
  readonly storeSlug: string;
  readonly orderId: string;
  readonly entitlementId: string;
  readonly fetchImpl?: typeof fetch | undefined;
}

const HEX_ANY = /^[0-9a-f]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHex(value: unknown, length: number): value is string {
  return typeof value === 'string' && value.length === length && HEX_ANY.test(value);
}

export function parseDescriptor(value: unknown): CredentialDescriptor | undefined {
  if (!isRecord(value)) return undefined;
  const status = value['credentialStatus'];
  const validStatus =
    status === null ||
    status === 'unclaimed' ||
    status === 'issuing' ||
    status === 'active' ||
    status === 'issue_failed' ||
    status === 'revoked';
  const contract = value['contractAddress'];
  // Absent on servers that predate the restore-from-wallet path; treated as unknown, not invalid.
  const commitment = value['commitment'];
  if (
    typeof value['entitlementId'] !== 'string' ||
    !isHex(value['scopeHex'], 64) ||
    typeof value['networkId'] !== 'string' ||
    !(contract === null || typeof contract === 'string') ||
    typeof value['claimed'] !== 'boolean' ||
    !validStatus ||
    !(commitment === undefined || commitment === null || isHex(commitment, 64))
  ) {
    return undefined;
  }
  return {
    entitlementId: value['entitlementId'],
    scopeHex: value['scopeHex'],
    networkId: value['networkId'],
    contractAddress: contract,
    claimed: value['claimed'],
    credentialStatus: status,
    commitment: typeof commitment === 'string' ? commitment : null,
  };
}

export function parseChallenge(value: unknown): ChallengeDescriptor | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value['challengeId'] !== 'string' ||
    !isHex(value['challenge'], 64) ||
    typeof value['epoch'] !== 'string' ||
    typeof value['deadline'] !== 'number' ||
    !isHex(value['scopeHex'], 64) ||
    !isHex(value['entitlementIdHex'], 64) ||
    !isHex(value['proofRecordHex'], 64) ||
    typeof value['contractAddress'] !== 'string' ||
    typeof value['networkId'] !== 'string'
  ) {
    return undefined;
  }
  return {
    challengeId: value['challengeId'],
    challenge: value['challenge'],
    epoch: value['epoch'],
    deadline: value['deadline'],
    scopeHex: value['scopeHex'],
    entitlementIdHex: value['entitlementIdHex'],
    proofRecordHex: value['proofRecordHex'],
    contractAddress: value['contractAddress'],
    networkId: value['networkId'],
  };
}

export function parseClaimChallenge(value: unknown): ClaimChallenge | undefined {
  if (!isRecord(value)) return undefined;
  if (!isHex(value['challenge'], 64) || typeof value['expiresAt'] !== 'string') return undefined;
  return { challenge: value['challenge'], expiresAt: value['expiresAt'] };
}

export function parseChallengeStatus(value: unknown): ChallengeStatus | undefined {
  if (!isRecord(value)) return undefined;
  const status = value['status'];
  if (
    typeof value['challengeId'] !== 'string' ||
    (status !== 'issued' && status !== 'verified' && status !== 'expired') ||
    typeof value['deadline'] !== 'number'
  ) {
    return undefined;
  }
  return { challengeId: value['challengeId'], status, deadline: value['deadline'] };
}

/** Maps a non-2xx answer to buyer text. The response body is never echoed, only its status. */
export function messageForStatus(status: number): string {
  switch (status) {
    case 400:
      return CREDENTIAL_TEXT.badRequest;
    case 404:
      return CREDENTIAL_TEXT.notFound;
    case 409:
      return CREDENTIAL_TEXT.claimConflict;
    case 503:
      return CREDENTIAL_TEXT.unavailable;
    default:
      return CREDENTIAL_TEXT.unavailable;
  }
}

export function createCredentialApi(options: CredentialApiOptions) {
  const base = `${options.apiBaseUrl.replace(/\/+$/, '')}/v1/public/stores/${encodeURIComponent(
    options.storeSlug,
  )}/orders/${encodeURIComponent(options.orderId)}/entitlements/${encodeURIComponent(
    options.entitlementId,
  )}`;
  const doFetch = options.fetchImpl ?? ((input, init) => fetch(input, init));

  async function request(
    path: string,
    init: RequestInit,
  ): Promise<{ status: number; body: unknown }> {
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        ...init,
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          accept: 'application/json',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
        },
      });
    } catch {
      return { status: 0, body: undefined };
    }
    const body: unknown = await response.json().catch(() => undefined);
    return { status: response.status, body };
  }

  return {
    async getDescriptor(): Promise<ApiOutcome<CredentialDescriptor>> {
      const { status, body } = await request('/credential', { method: 'GET' });
      const value = status === 200 ? parseDescriptor(body) : undefined;
      return value ? { ok: true, value } : { ok: false, status, message: messageForStatus(status) };
    },
    async createClaimChallenge(): Promise<ApiOutcome<ClaimChallenge>> {
      const { status, body } = await request('/credential-claim-challenges', {
        method: 'POST',
        body: '{}',
      });
      const value = status === 201 || status === 200 ? parseClaimChallenge(body) : undefined;
      return value ? { ok: true, value } : { ok: false, status, message: messageForStatus(status) };
    },
    async claim(input: ClaimRequest): Promise<ClaimOutcome> {
      const { status, body } = await request('/credential-claim', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      return status === 200 || status === 201
        ? { ok: true }
        : {
            ok: false,
            status,
            message: messageForStatus(status),
            staleChallenge: status === 400 && errorMessageOf(body) === STALE_CHALLENGE_MESSAGE,
          };
    },
    async createChallenge(): Promise<ApiOutcome<ChallengeDescriptor>> {
      const { status, body } = await request('/credential-challenges', {
        method: 'POST',
        body: '{}',
      });
      const value = status === 201 || status === 200 ? parseChallenge(body) : undefined;
      return value ? { ok: true, value } : { ok: false, status, message: messageForStatus(status) };
    },
    async getChallenge(challengeId: string): Promise<ApiOutcome<ChallengeStatus>> {
      const { status, body } = await request(
        `/credential-challenges/${encodeURIComponent(challengeId)}`,
        { method: 'GET' },
      );
      const value = status === 200 ? parseChallengeStatus(body) : undefined;
      return value ? { ok: true, value } : { ok: false, status, message: messageForStatus(status) };
    },
  };
}

export type CredentialApi = ReturnType<typeof createCredentialApi>;
