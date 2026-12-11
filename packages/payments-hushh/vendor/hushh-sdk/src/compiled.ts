// CompiledContract builders for the two Hushh contracts, wired to the SDK's
// witnesses. `assets` is where that contract's compiled ZK assets live: a
// directory in Node (…/managed/hushh_vault) or a URL path in the browser
// (/zk/hushh_vault). The SDK does not bundle proving keys.

import { CompiledContract } from '@midnight-ntwrk/compact-js';

import * as Vault from './contracts/vault.js';
import * as Registry from './contracts/registry.js';
import { makeRegistryWitnesses, makeVaultWitnesses, type Holder, type NoteSecret } from './witnesses.js';

// CompiledContract's generics are keyed to a concrete contract type; the SDK
// works with the loosely typed generated module, so go through `any` here.
const CC: any = CompiledContract;

export function compiledVault(secret: Holder<NoteSecret>, assets: string): any {
  return CC.make('hushh_vault', Vault.Contract).pipe(
    CC.withWitnesses(makeVaultWitnesses(secret)),
    CC.withCompiledFileAssets(assets),
  );
}

export function compiledRegistry(secret: Holder<Uint8Array>, assets: string): any {
  return CC.make('night_registry', Registry.Contract).pipe(
    CC.withWitnesses(makeRegistryWitnesses(secret)),
    CC.withCompiledFileAssets(assets),
  );
}
