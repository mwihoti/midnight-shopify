// Wallet-derived holder opening (THREAT_MODEL T11, wallet-bound commitment). The buyer's Midnight
// wallet signs a fixed, entitlement-scoped message through the DApp Connector (`signData`,
// unshielded key); the signature — never sent anywhere — is the entropy the holder secret and
// commitment salt are derived from. The same wallet re-produces the same signature, so the opening
// survives this browser's storage being cleared, unlike a device-generated one.
import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';
import { openingFromWalletSignature, walletHolderMessage } from '@veilcommerce/midnight/credential';

import type { HolderOpening } from './holder-store.js';

export interface WalletOpeningParams {
  readonly networkId: string;
  readonly scopeHex: string;
  readonly entitlementId: string;
}

export type WalletOpeningOutcome =
  | { readonly ok: true; readonly opening: HolderOpening }
  /**
   * `unsupported`: the connector predates `signData`. `nondeterministic`: the wallet randomizes
   * its signatures (both schemes are allowed to), so the opening could never be re-derived —
   * deriving from it anyway would silently lose the recovery property the buyer was promised.
   */
  | { readonly ok: false; readonly reason: 'unsupported' | 'nondeterministic' };

/**
 * Derives a holder opening from the connected wallet, or reports why it cannot. Signs the same
 * message twice on purpose: only a wallet whose signatures are deterministic can restore the
 * opening later, and the only way to know is to compare two signatures (the pattern the DApp
 * Connector docs use for signature-derived keys). A rejection or connector failure propagates as
 * a throw for the caller's error path.
 */
export async function deriveWalletOpening(
  api: ConnectedAPI,
  params: WalletOpeningParams,
): Promise<WalletOpeningOutcome> {
  if (typeof (api as { signData?: unknown }).signData !== 'function') {
    return { ok: false, reason: 'unsupported' };
  }
  const message = walletHolderMessage(params.networkId, params.scopeHex, params.entitlementId);
  const first = await api.signData(message, { encoding: 'text', keyType: 'unshielded' });
  const second = await api.signData(message, { encoding: 'text', keyType: 'unshielded' });
  if (
    typeof first?.signature !== 'string' ||
    first.signature.length === 0 ||
    first.signature !== second?.signature
  ) {
    return { ok: false, reason: 'nondeterministic' };
  }
  return { ok: true, opening: openingFromWalletSignature(first.signature) };
}
