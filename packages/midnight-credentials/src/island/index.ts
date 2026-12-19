// @veilcommerce/midnight-credentials/island: the buyer credential panel.
//
// Built by Vite (vite.island.config.ts) into dist/island/credential-panel.js (+ chunks and WASM assets) and
// loaded by apps/web at runtime, so Next.js never bundles Midnight code. Usage:
//
//   const { mountCredentialPanel } = await import('/midnight/credential-panel.js');
//   const unmount = mountCredentialPanel(el, { apiBaseUrl, storeSlug, orderId, entitlementId, zkAssetsBase });
//
// TESTNET ONLY: the panel refuses mainnet network ids and any wallet on a different network.
import './polyfills.js';

export { mountCredentialPanel } from './mount.js';
export type { MountCredentialPanelOptions, MountCredentialPanelInternals } from './mount.js';
export {
  createCredentialApi,
  parseDescriptor,
  parseChallenge,
  parseChallengeStatus,
  messageForStatus,
} from './api.js';
export type { ApiOutcome, ChallengeDescriptor, ChallengeStatus, ClaimRequest } from './api.js';
export { ensureHolderOpening, loadHolderOpening } from './holder-store.js';
export type { HolderOpening, KeyValueStore } from './holder-store.js';
export { panelForDescriptor, storageKey } from './state.js';
export type { CredentialDescriptor, CredentialStatus, PanelKind, PanelState } from './state.js';
export { CREDENTIAL_PRIVACY_STATEMENT, CREDENTIAL_TESTNET_LABEL, CREDENTIAL_TEXT } from './text.js';
export { assertSameNetwork, assertTestNetwork } from './network.js';

/** Bumped when the mount contract changes; the web host checks it before mounting. */
export const CREDENTIAL_ISLAND_VERSION = 'credential-island-v1';
