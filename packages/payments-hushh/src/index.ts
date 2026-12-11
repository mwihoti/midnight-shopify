// @veilcommerce/payments-hushh: Hushh Protocol ("social payments on Midnight") integration.
//
// This package deliberately carries its OWN Midnight toolchain tuple (Ledger 9.1 era: Compact 0.36.1,
// compact-runtime 0.21.0, Midnight.js 5.0.2), because the Hushh contracts deployed on Midnight preprod
// were compiled with it and compact-runtime refuses artifacts from another toolchain. The rest of the
// repository (packages/midnight, contracts/purchase-entitlement) stays on 0.37.0 / 0.22.0 / 6.0.0. Never
// import compiled Hushh modules from a package that uses the other runtime.
//
// Entry points:
//   '@veilcommerce/payments-hushh'          (this file) platform-neutral: vendored SDK + pinned constants
//   '@veilcommerce/payments-hushh/server'   Node-only: createHushhAdapter, HushhLedgerReader, watcher, quote
//   '@veilcommerce/payments-hushh/client'   browser-safe: parsePayInstructions, buildDepositCall, network guard
//   '@veilcommerce/payments-hushh/testing'  SIMULATION chain for tests (real compiled circuits, no network);
//                                            createHushhAdapter refuses it unless allowSimulation + APP_ENV=local
//
// TESTNET ONLY. NIGHT on preprod/localnet is a test token with no monetary value. Hushh is a prototype,
// unaudited; upstream says "do not use with real value". HUSHH_NETWORK is limited to
// `undeployed` | `preprod` (Hushh is not deployed on `preview`; mainnet is refused everywhere).
//
// Honest privacy statement (upstream README, qualified; repeat it in any UI built on this package):
//   PRIVATE  - the recipient's identity is not in the tip; passport secrets never leave the owner's
//              device (only key hashes are on chain). Upstream's "no server learns who got paid" does
//              NOT hold here: the store server chooses the commitment for a known merchant, so it knows
//              which merchant each invoice pays (it never holds the merchant key).
//   PUBLIC   - tips are unshielded NIGHT: sender wallet, amount and receiving wallet are public; a claim
//              reveals which deposit it spent; names, payment keys and linked handles are public; claim
//              links are bearer secrets.

export * from '../vendor/hushh-sdk/src/index.js';
export { DEPLOYMENTS as HUSHH_NETWORKS } from '../vendor/hushh-sdk/src/networks.generated.js';

/**
 * The toolchain tuple the Hushh preprod contracts were compiled with, and therefore the one this
 * package compiles and runs them with. Keep in sync with scripts/compile.mjs, package.json and
 * vendor/hushh-sdk/NOTICE.md. Asserted by test/toolchain.test.ts against the generated artifacts.
 */
export const HUSHH_TOOLCHAIN = {
  /** `compact compile +0.36.1 --version` */
  compact: '0.36.1',
  /** `pragma language_version >= 0.28.0` in the vendored contracts */
  language: '0.28.0',
  /** `@midnight-ntwrk/compact-runtime` (compiled modules call `checkRuntimeVersion('0.21.0')`) */
  compactRuntime: '0.21.0',
  /** `@midnightntwrk/midnight-js-*` */
  midnightJs: '5.0.2',
  /** `@midnightntwrk/ledger-v9` (same pin as the root `overrides`) */
  ledger: '1.0.2',
} as const;

/** Midnight network ids Hushh is deployed on. `preview` is NOT one of them; mainnet is never allowed. */
export const HUSHH_NETWORK_IDS = ['undeployed', 'preprod'] as const;
export type HushhNetworkId = (typeof HUSHH_NETWORK_IDS)[number];

/** Buyer-facing label that must accompany every Hushh payment surface. */
export { HUSHH_TESTNET_LABEL } from './common/pay-instructions.js';
