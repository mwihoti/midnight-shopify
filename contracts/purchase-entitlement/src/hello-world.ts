// Bindings for the hello-world (official counter) spike contract. No witnesses.
import { CompiledContract } from '@midnightntwrk/midnight-js-protocol/v9/compact-js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Contract } from './managed/hello-world/contract/index.js';

export {
  Contract as HelloWorldContract,
  ledger as helloWorldLedger,
  type Ledger as HelloWorldLedger,
} from './managed/hello-world/contract/index.js';

export type HelloWorldCircuitId = 'increment';

export const helloWorldZkConfigPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'managed',
  'hello-world',
);

export const CompiledHelloWorld = CompiledContract.make('HelloWorld', Contract).pipe(
  CompiledContract.withVacantWitnesses,
  CompiledContract.withCompiledFileAssets(helloWorldZkConfigPath),
);
