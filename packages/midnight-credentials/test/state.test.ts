import { describe, expect, it } from 'vitest';

import {
  panelForDescriptor,
  storageKey,
  isTerminalChallengeStatus,
  type CredentialDescriptor,
} from '../src/island/state.js';
import { CREDENTIAL_TEXT } from '../src/island/text.js';

const base: CredentialDescriptor = {
  entitlementId: '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b',
  scopeHex: 'aa'.repeat(32),
  networkId: 'undeployed',
  contractAddress: '02'.repeat(32),
  claimed: false,
  credentialStatus: null,
  commitment: null,
};

describe('credential panel state', () => {
  it('namespaces the holder storage key by entitlement and version', () => {
    expect(storageKey(base.entitlementId)).toBe(`veilcommerce:credential:v1:${base.entitlementId}`);
  });

  it('maps an unclaimed descriptor to the unclaimed state', () => {
    expect(panelForDescriptor(base, CREDENTIAL_TEXT)).toEqual({ kind: 'unclaimed' });
  });

  it('maps each server credential status to the buyer-facing state', () => {
    const claimed = { ...base, claimed: true };
    expect(panelForDescriptor({ ...claimed, credentialStatus: 'active' }, CREDENTIAL_TEXT)).toEqual(
      { kind: 'claimed' },
    );
    expect(
      panelForDescriptor({ ...claimed, credentialStatus: 'issuing' }, CREDENTIAL_TEXT),
    ).toEqual({
      kind: 'claimed',
      message: CREDENTIAL_TEXT.issuing,
    });
    expect(
      panelForDescriptor({ ...claimed, credentialStatus: 'issue_failed' }, CREDENTIAL_TEXT),
    ).toEqual({
      kind: 'error',
      message: CREDENTIAL_TEXT.issueFailed,
    });
    expect(
      panelForDescriptor({ ...claimed, credentialStatus: 'revoked' }, CREDENTIAL_TEXT),
    ).toEqual({
      kind: 'error',
      message: CREDENTIAL_TEXT.revoked,
    });
  });

  it('treats only verified and expired as terminal challenge statuses', () => {
    expect(isTerminalChallengeStatus('verified')).toBe(true);
    expect(isTerminalChallengeStatus('expired')).toBe(true);
    expect(isTerminalChallengeStatus('issued')).toBe(false);
  });
});
