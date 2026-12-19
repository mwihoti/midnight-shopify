// On-chain spike for the purchase-entitlement contract against the LOCAL devnet (network id "undeployed").
//
//   pnpm --filter @veilcommerce/contracts-purchase-entitlement run env:up     # node + indexer + proof server
//   pnpm --filter @veilcommerce/contracts-purchase-entitlement run e2e:onchain
//   pnpm --filter @veilcommerce/contracts-purchase-entitlement run env:down
//
// TESTNET ONLY. The genesis seed below is public dev-chain funding and must never be used on any other network.
// Runs deploy, issue, proveEntitlement (plus a replay and a revoked-holder negative case), and revoke as real
// transactions, then reads the contract state back through the indexer.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  deployContract,
  getPublicStates,
  submitCallTx,
} from '@midnightntwrk/midnight-js-contracts';
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/midnight-js-protocol/v9/compact-js';
import {
  LocalTestConfiguration,
  MidnightWalletProvider,
  createDefaultTestLogger,
  initializeMidnightProviders,
} from '@midnightntwrk/testkit-js';

import {
  Contract,
  ledger,
  pureCircuits,
} from '../src/managed/purchase-entitlement/contract/index.js';
import { type PurchaseEntitlementPrivateState, witnesses } from '../src/witnesses.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const purchaseEntitlementZkConfigPath = path.resolve(
  here,
  '..',
  'src',
  'managed',
  'purchase-entitlement',
);

const GENESIS_DEV_SEED = '0000000000000000000000000000000000000000000000000000000000000001';
const PRIVATE_STATE_ID = 'purchaseEntitlementSpike';

const compiledContract = CompiledContract.make('PurchaseEntitlement', Contract).pipe(
  CompiledContract.withWitnesses(witnesses),
  CompiledContract.withCompiledFileAssets(purchaseEntitlementZkConfigPath),
);

const random32 = (): Uint8Array => new Uint8Array(randomBytes(32));
const started = Date.now();
const stamp = (): string => `[+${((Date.now() - started) / 1000).toFixed(1)}s]`;
const say = (message: string): void => console.log(`${stamp()} ${message}`);

function summarizeTx(label: string, data: Record<string, unknown>): void {
  const pub = (data['public'] ?? {}) as Record<string, unknown>;
  say(`${label}: public keys=${Object.keys(pub).join(',')}`);
  for (const key of ['txId', 'txHash', 'blockHeight', 'blockHash', 'contractAddress']) {
    if (pub[key] !== undefined)
      say(`  ${key}=${typeof pub[key] === 'object' ? JSON.stringify(pub[key]) : String(pub[key])}`);
  }
}

async function readState(
  providers: ReturnType<typeof initializeMidnightProviders>,
  address: string,
) {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      const states = await getPublicStates(providers.publicDataProvider as never, address as never);
      const decoded = states.contractState.deserialize({
        v9: ContractState,
      } as never) as unknown as {
        data: unknown;
      };
      return ledger(decoded.data as never);
    } catch (error) {
      if (attempt === 30) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  throw new Error('indexer never returned contract state');
}

async function expectFailure(label: string, action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
    say(`NEGATIVE CASE "${label}": UNEXPECTEDLY SUCCEEDED`);
    process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    say(`NEGATIVE CASE "${label}": rejected as expected -> ${message.split('\n')[0]}`);
  }
}

async function main(): Promise<void> {
  const logger = createDefaultTestLogger();
  const env = new LocalTestConfiguration({ indexer: 8088, node: 9944, proofServer: 6300 });

  say('building genesis-funded wallet (undeployed)');
  const wallet = await MidnightWalletProvider.build(logger, env, GENESIS_DEV_SEED);
  await wallet.start(true);
  say(`wallet ready; coin public key present=${wallet.getCoinPublicKey() !== undefined}`);

  const providers = initializeMidnightProviders(wallet, env, {
    privateStateStoreName: 'purchase-entitlement-spike',
    zkConfigPath: purchaseEntitlementZkConfigPath,
  });

  const issuerSecretKey = random32();
  const holderSecret = random32();
  const entitlementSalt = random32();
  const scope = random32();
  const entitlementId = random32();
  const issuerPk = pureCircuits.deriveIssuerPk(issuerSecretKey);
  const commitment = pureCircuits.entitlementCommitment(
    holderSecret,
    scope,
    entitlementId,
    entitlementSalt,
  );
  const initialPrivateState: PurchaseEntitlementPrivateState = {
    issuerSecretKey,
    holderSecret,
    entitlementSalt,
    scope,
    entitlementId,
  };

  say('DEPLOY purchase-entitlement');
  const deployed = await deployContract(
    providers as never,
    {
      compiledContract,
      privateStateId: PRIVATE_STATE_ID,
      initialPrivateState,
      args: [issuerPk],
    } as never,
  );
  const deployTxData = deployed.deployTxData as unknown as Record<string, unknown>;
  summarizeTx('deploy', deployTxData);
  const contractAddress = (deployTxData['public'] as { contractAddress: string }).contractAddress;
  say(`contract address=${contractAddress}`);

  const callOptions = (circuitId: string, args: unknown[]) =>
    ({
      compiledContract,
      contractAddress,
      circuitId,
      privateStateId: PRIVATE_STATE_ID,
      args,
    }) as never;

  say('ISSUE commitment');
  const issued = await submitCallTx(providers as never, callOptions('issue', [commitment]));
  summarizeTx('issue', issued as unknown as Record<string, unknown>);
  let state = await readState(providers, contractAddress);
  say(
    `after issue: entitlements.firstFree=${state.entitlements.firstFree()} root=${String(state.entitlements.root().field)}`,
  );

  const challenge = random32();
  const epoch = 1n;
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);

  say('PROVE entitlement (real proof, Merkle membership)');
  const proved = await submitCallTx(
    providers as never,
    callOptions('proveEntitlement', [scope, entitlementId, challenge, epoch, deadline]),
  );
  summarizeTx('prove', proved as unknown as Record<string, unknown>);
  state = await readState(providers, contractAddress);
  const nullifier = pureCircuits.challengeNullifier(challenge, holderSecret, epoch);
  say(`after prove: nullifiers.member(nullifier)=${state.nullifiers.member(nullifier)}`);
  const record = pureCircuits.proofRecord(challenge, scope, entitlementId);
  say(`after prove: fulfilled.member(proofRecord)=${state.fulfilled.member(record)}`);

  await expectFailure('replay the same challenge', () =>
    submitCallTx(
      providers as never,
      callOptions('proveEntitlement', [scope, entitlementId, challenge, epoch, deadline]),
    ),
  );

  say('REVOKE commitment');
  const revoked = await submitCallTx(providers as never, callOptions('revoke', [commitment]));
  summarizeTx('revoke', revoked as unknown as Record<string, unknown>);
  state = await readState(providers, contractAddress);
  const handle = pureCircuits.revocationHandle(commitment);
  say(
    `after revoke: revokedHandles.member(handle)=${state.revokedHandles.member(handle)} size=${state.revokedHandles.size()}`,
  );

  await expectFailure('prove after revoke', () =>
    submitCallTx(
      providers as never,
      callOptions('proveEntitlement', [scope, entitlementId, random32(), epoch, deadline]),
    ),
  );

  say('DONE');
  await wallet.stop();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
