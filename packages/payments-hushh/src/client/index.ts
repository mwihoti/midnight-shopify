// @veilcommerce/payments-hushh/client — browser-safe entry for the "Pay with Hushh" checkout island.
// No Node imports anywhere below this entry. It still needs the compiled vault module (and therefore
// @midnight-ntwrk/compact-runtime WASM) to recompute the commitment; the island bundles that with Vite.
//
// Wallet (DApp connector) wiring, UI and the status poller are the next stage's job. The contract is:
//   const ins = parsePayInstructions(invoice.payInstructions);
//   assertNetworkAllowed(walletNetworkId, ins.networkId);        // throws on mismatch / mainnet
//   const { commitment, amount, ct } = buildDepositCall(ins);     // seals (rho, amount) to the merchant
//   await vaultHandle.callTx.deposit(commitment, amount, ct);     // through the connected wallet
// Show HUSHH_TESTNET_LABEL and the privacy statement (README) on every surface.

export { assertNetworkAllowed, buildDepositCall, parsePayInstructions } from './deposit.js';
export type { DepositCall } from './deposit.js';
export {
  HUSHH_PAY_INSTRUCTIONS_VERSION,
  HUSHH_TESTNET_LABEL,
  payInstructionsSchema,
  payInstructionsWireSchema,
  type HushhPayInstructions,
  type HushhPayInstructionsWire,
} from '../common/pay-instructions.js';
export {
  NIGHT_ASSET,
  NIGHT_BASE_UNITS_PER_NIGHT,
  NIGHT_DECIMALS,
  UINT64_MAX,
  bytesToHex,
  fieldToHex,
  hexToBytesExact,
  hexToField,
  isFieldHex,
  isMainnetLike,
  midnightNetworkString,
  parseUint64,
} from '../common/encoding.js';
export type { SealedNote } from '../../vendor/hushh-sdk/src/notes.js';
