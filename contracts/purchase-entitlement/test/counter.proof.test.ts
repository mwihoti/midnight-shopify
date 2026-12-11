// OPT-IN REAL-PROOF TEST: builds an unproven `increment` call transaction for the hello-world
// counter with Midnight.js 6 and asks a running proof server (midnightntwrk/proof-server:9.0.2) to
// produce the real ZK proof for it.
//
//   pnpm run compile:zk      # proving keys are required (--skip-zk output is not enough)
//   pnpm run proof:up        # docker compose: proof server on http://127.0.0.1:6300
//   pnpm run test:proof      # VEIL_RUN_PROOF_TESTS=1 vitest run test/counter.proof.test.ts
//   pnpm run proof:down
//
// No node, indexer or wallet is involved: coin/encryption keys are freshly sampled, the initial
// contract state comes from running the constructor locally, and the transaction is never balanced
// or submitted. This is the cheapest "real proof" evidence short of the full standalone network.
// Pattern: midnightntwrk/midnight-js packages/http-client-proof-provider/src/test/commons.ts.
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  createUnprovenCallTxFromInitialStates,
  createUnprovenDeployTxFromVerifierKeys,
} from '@midnightntwrk/midnight-js-contracts';
import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import {
  LedgerParameters,
  sampleCoinPublicKey,
  sampleEncryptionPublicKey,
  sampleSigningKey,
  Transaction,
  ZswapChainState,
} from '@midnightntwrk/midnight-js-protocol/v9';
import {
  SerializedLedgerParameters,
  SerializedZswapChainState,
} from '@midnightntwrk/midnight-js-types';
import { describe, expect, it } from 'vitest';

import {
  CompiledHelloWorld,
  type HelloWorldCircuitId,
  helloWorldZkConfigPath,
} from '../src/hello-world.js';

const PROOF_SERVER_URL = process.env['MIDNIGHT_PROOF_SERVER_URL'] ?? 'http://127.0.0.1:6300';
// Local devnet network id; never mainnet. Hex keys are not checked against it (see MidnightConfig docs).
const NETWORK_ID = process.env['MIDNIGHT_NETWORK_ID'] ?? 'undeployed';
const CONFIG = { networkId: NETWORK_ID, ttlSeconds: 3600 };

describe('hello-world counter: real proof via proof server 9.0.2', () => {
  it('has proving keys compiled (run `pnpm run compile:zk` first)', () => {
    expect(existsSync(path.join(helloWorldZkConfigPath, 'keys', 'increment.prover'))).toBe(true);
    expect(existsSync(path.join(helloWorldZkConfigPath, 'keys', 'increment.verifier'))).toBe(true);
  });

  it('proof server answers /version with 9.0.x and /ready', async () => {
    const version = await fetch(new URL('/version', PROOF_SERVER_URL));
    expect(version.ok).toBe(true);
    expect((await version.text()).trim()).toMatch(/^9\.0\.\d+/);
    const ready = await fetch(new URL('/ready', PROOF_SERVER_URL));
    expect(ready.ok).toBe(true);
  });

  it('proves a real `increment` call transaction with the proof server', async () => {
    expect(NETWORK_ID).not.toContain('mainnet');
    const zkConfigProvider = new NodeZkConfigProvider<HelloWorldCircuitId>(helloWorldZkConfigPath);
    const coinPublicKey = sampleCoinPublicKey();
    const encryptionPublicKey = sampleEncryptionPublicKey();

    // 1. Run the constructor locally to get the initial public state (what a deploy would publish).
    const deploy = await createUnprovenDeployTxFromVerifierKeys(
      zkConfigProvider,
      coinPublicKey,
      { compiledContract: CompiledHelloWorld, signingKey: sampleSigningKey() },
      encryptionPublicKey,
      CONFIG,
    );
    expect(deploy.era).toBe('v9');

    // 2. Build the unproven `increment` call against that state, entirely offline.
    const call = await createUnprovenCallTxFromInitialStates(
      zkConfigProvider,
      {
        compiledContract: CompiledHelloWorld,
        circuitId: 'increment',
        contractAddress: deploy.public.contractAddress,
        coinPublicKey,
        initialContractState: deploy.public.initialContractState,
        initialZswapChainState: SerializedZswapChainState.fromBytes(
          'v9',
          new ZswapChainState().serialize(),
        ),
        ledgerParameters: SerializedLedgerParameters.fromBytes(
          'v9',
          LedgerParameters.initialParameters().serialize(),
        ),
        config: CONFIG,
      },
      encryptionPublicKey,
    );
    expect(call.era).toBe('v9');

    // 3. Ask the proof server for the real proof (POST /check + /prove for the `increment` circuit).
    const proofProvider = httpClientProofProvider(PROOF_SERVER_URL, zkConfigProvider);
    const started = Date.now();
    const proven = await proofProvider.proveTx(call.private.unprovenTx, { timeout: 5 * 60_000 });
    const ms = Date.now() - started;
    expect(proven.era).toBe('v9');

    // The proven tx must deserialize with the ledger-9 Transaction class and still carry our call.
    const tx = proven.deserialize({ v9: Transaction });
    const rendered = tx.toString();
    expect(rendered).toContain('increment');
    // eslint-disable-next-line no-console
    console.log(
      `[proof] increment call proven by ${PROOF_SERVER_URL} in ${ms} ms; tx dump ${rendered.length} chars`,
    );
  });
});
