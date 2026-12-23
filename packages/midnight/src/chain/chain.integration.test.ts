import { randomBytes, randomUUID } from 'node:crypto';

import { submitCallTx } from '@midnightntwrk/midnight-js-contracts';
import {
  CompiledPurchaseEntitlement,
  emptyPrivateState,
} from '@veilcommerce/contracts-purchase-entitlement';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  bytesToHex,
  commitmentFor,
  entitlementIdBytes,
  proofRecordFor,
  storeScope,
} from '../credential.js';
import { endpointsFromEnv, type MidnightEndpoints } from '../index.js';
import { buildChainProviders, type ChainProviders } from './providers.js';
import { GENESIS_DEV_SEED, buildSeedWallet, type SeedWallet } from './wallet.js';
import { PurchaseEntitlementIssuerChain } from './issuer.js';
import { isProofFulfilled } from './state.js';

const enabled = process.env['MIDNIGHT_INTEGRATION'] === '1';
const HOLDER_PRIVATE_STATE_ID = 'purchaseEntitlementHolderIt';
const STEP_TIMEOUT_MS = 900_000;

describe.skipIf(!enabled)('purchase-entitlement chain (devnet, MIDNIGHT_INTEGRATION=1)', () => {
  let endpoints: MidnightEndpoints;
  let wallet: SeedWallet;
  let providers: ChainProviders;
  let contractAddress: string;
  const issuerSecretKey = new Uint8Array(randomBytes(32));
  const holderSecret = new Uint8Array(randomBytes(32));
  const salt = new Uint8Array(randomBytes(32));
  const scope = storeScope(`it-${randomUUID()}`);
  const entitlementId = entitlementIdBytes(randomUUID());
  const commitment = commitmentFor({ holderSecret, salt, scope, entitlementId });
  const commitmentHex = bytesToHex(commitment);
  const challenge = new Uint8Array(randomBytes(32));
  const epoch = 1n;

  beforeAll(async () => {
    endpoints = endpointsFromEnv({ MIDNIGHT_NETWORK_ID: 'undeployed' });
    wallet = await buildSeedWallet({ endpoints, seedHex: GENESIS_DEV_SEED });
    await wallet.start();
    await wallet.waitUntilSynced();
    providers = buildChainProviders({
      endpoints,
      wallet,
      privateStateStoreName: `chain-it-${randomUUID()}`,
      privateStatePassword: `Chain-${randomBytes(12).toString('hex')}!Aa`,
    });
  }, STEP_TIMEOUT_MS);

  afterAll(async () => {
    await wallet?.stop();
  }, 60_000);

  it(
    'deploys the contract with the issuer key',
    async () => {
      const deployed = await PurchaseEntitlementIssuerChain.deploy({
        endpoints,
        providers,
        issuerSecretKey,
      });
      contractAddress = deployed.contractAddress;
      expect(contractAddress).toMatch(/^[0-9a-f]{64}$/i);
      expect(deployed.deployTx.txId).not.toBe('');
      expect(deployed.deployTx.blockHeight).toBeGreaterThan(0);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    'issues a commitment and reports it issued on a fresh connection',
    async () => {
      const issuer = await PurchaseEntitlementIssuerChain.connect({
        endpoints,
        providers,
        issuerSecretKey,
        contractAddress,
      });
      expect(await issuer.findByCommitment(commitmentHex)).toBe('absent');
      const tx = await issuer.issue(commitmentHex);
      expect(tx.txId).not.toBe('');
      expect(await issuer.findByCommitment(commitmentHex)).toBe('issued');
    },
    STEP_TIMEOUT_MS,
  );

  it(
    'a holder proof is visible to a verifier through isProofFulfilled',
    async () => {
      await providers.privateStateProvider
        .forContract(contractAddress)
        .set(
          HOLDER_PRIVATE_STATE_ID,
          emptyPrivateState({ holderSecret, entitlementSalt: salt, scope, entitlementId }),
        );
      await submitCallTx(providers, {
        compiledContract: CompiledPurchaseEntitlement,
        contractAddress,
        circuitId: 'proveEntitlement',
        privateStateId: HOLDER_PRIVATE_STATE_ID,
        args: [
          scope,
          entitlementId,
          challenge,
          epoch,
          BigInt(Math.floor(Date.now() / 1000) + 3600),
        ],
      });

      expect(
        await isProofFulfilled({
          endpoints,
          contractAddress,
          proofRecord: proofRecordFor(challenge, scope, entitlementId),
        }),
      ).toBe(true);
      expect(
        await isProofFulfilled({
          endpoints,
          contractAddress,
          proofRecord: proofRecordFor(new Uint8Array(randomBytes(32)), scope, entitlementId),
        }),
      ).toBe(false);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    'revokes the commitment and reports it revoked',
    async () => {
      const issuer = await PurchaseEntitlementIssuerChain.connect({
        endpoints,
        providers,
        issuerSecretKey,
        contractAddress,
      });
      await issuer.revoke(commitmentHex);
      expect(await issuer.findByCommitment(commitmentHex)).toBe('revoked');
    },
    STEP_TIMEOUT_MS,
  );
});
