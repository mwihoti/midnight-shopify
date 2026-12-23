export type CredentialStatus = 'unclaimed' | 'issuing' | 'active' | 'issue_failed' | 'revoked';

export interface CredentialDescriptor {
  readonly entitlementId: string;
  readonly scopeHex: string;
  readonly networkId: string;
  readonly contractAddress: string | null;
  readonly claimed: boolean;
  readonly credentialStatus: CredentialStatus | null;
  /**
   * The claimed commitment (already public on-chain calldata), or null before a claim. Lets the
   * restore-from-wallet path check a re-derived opening against the credential that actually
   * exists instead of discovering a mismatch at proof time.
   */
  readonly commitment: string | null;
}

export type PanelKind =
  'loading' | 'unclaimed' | 'claiming' | 'claimed' | 'proving' | 'verified' | 'expired' | 'error';

/** What the host page may observe. Never holds secrets: messages are fixed texts or sanitised errors. */
export interface PanelState {
  readonly kind: PanelKind;
  readonly message?: string;
  readonly txId?: string;
}

export function storageKey(entitlementId: string): string {
  return `veilcommerce:credential:v1:${entitlementId}`;
}

/** Maps the server's view of a credential onto what the buyer should see next. */
export function panelForDescriptor(
  descriptor: CredentialDescriptor,
  text: { issuing: string; issueFailed: string; revoked: string },
): PanelState {
  if (!descriptor.claimed || descriptor.credentialStatus === null) return { kind: 'unclaimed' };
  switch (descriptor.credentialStatus) {
    case 'active':
      return { kind: 'claimed' };
    case 'issuing':
      return { kind: 'claimed', message: text.issuing };
    case 'issue_failed':
      return { kind: 'error', message: text.issueFailed };
    case 'revoked':
      return { kind: 'error', message: text.revoked };
    case 'unclaimed':
      return { kind: 'unclaimed' };
  }
}

export function isTerminalChallengeStatus(status: string): boolean {
  return status === 'verified' || status === 'expired';
}
