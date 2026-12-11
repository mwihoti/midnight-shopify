// @veilcommerce/payments-hushh/island — the browser "Pay with Hushh" island.
//
// Built by Vite (vite.island.config.ts) into dist/island/hushh-pay.js (+ WASM assets) and loaded by apps/web
// at runtime from /hushh/hushh-pay.js, so Next.js/Turbopack never bundles the Midnight WASM. Usage:
//
//   const { mountHushhPay } = await import('/hushh/hushh-pay.js');
//   const unmount = mountHushhPay(el, { instructions, zkAssetsBase: '/hushh/zk', onPaid, onError });
//
// TESTNET ONLY: the island refuses any network id containing `mainnet` and any wallet that is not on the
// invoice's network. Every render shows "TESTNET · NIGHT has no monetary value" and the privacy statement.
import './polyfills.js';

export { mountHushhPay, errorText } from './mount.js';
export type { MountHushhPayProps, MountHushhPayInternals, PayInstructionsInput } from './mount.js';
export { discoverWallets, LACE_RDNS, SUPPORTED_CONNECTOR_MAJOR } from './wallets.js';
export type { DiscoveredWallet } from './wallets.js';
export { initialState, reduce, canPay, DEFAULT_PROOF_SERVER_URL } from './state.js';
export type {
  IslandEvent,
  IslandPhase,
  IslandState,
  ConnectedWallet,
  ProverChoice,
} from './state.js';
export {
  HUSHH_PRIVACY_STATEMENT,
  HUSHH_TESTNET_LABEL,
  ISLAND_TEXT,
  PAY_STEPS,
  PAY_STEP_LABELS,
  formatNight,
} from './text.js';
export type { PayStep } from './text.js';
export type { IndexerEndpoints, ProofBackend } from './providers.js';
export type { DepositExecution, DepositExecutor, DepositReceipt } from './pay.js';
export type { HushhPayInstructions, HushhPayInstructionsWire } from '../common/pay-instructions.js';

/** Bumped when the mount contract (props / exports) changes; the Next wrapper checks it. */
export const HUSHH_ISLAND_VERSION = 'hushh-island-v1';
