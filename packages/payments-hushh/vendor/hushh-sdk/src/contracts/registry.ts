// Single import point for the compiled Night registry contract module.
// VeilCommerce modification (see ../../NOTICE.md): upstream imports `./managed/night_registry/index.js`
// (a copy synced from the Hushh monorepo); we import our own Compact 0.36.1 build produced by
// scripts/compile.mjs into packages/payments-hushh/src/managed/ (gitignored).
import * as RegistryModule from '../../../../src/managed/night_registry/contract/index.js';
export type { Ledger, Witnesses } from '../../../../src/managed/night_registry/contract/index.js';
export const { Contract, ledger, pureCircuits } = RegistryModule as any as typeof RegistryModule;
