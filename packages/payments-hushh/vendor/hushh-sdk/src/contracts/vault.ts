// Single import point for the compiled Hushh vault contract module.
// VeilCommerce modification (see ../../NOTICE.md): upstream imports `./managed/hushh_vault/index.js`
// (a copy synced from the Hushh monorepo); we import our own Compact 0.36.1 build produced by
// scripts/compile.mjs into packages/payments-hushh/src/managed/ (gitignored).
import * as VaultModule from '../../../../src/managed/hushh_vault/contract/index.js';
export type { Ledger, Witnesses } from '../../../../src/managed/hushh_vault/contract/index.js';
export const { Contract, ledger, pureCircuits } = VaultModule as any as typeof VaultModule;
