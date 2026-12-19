// Deploys the purchase-entitlement contract to a test network and records where it lives.
//
//   MIDNIGHT_NETWORK_ID=undeployed|preview  (default undeployed; mainnet and preprod are refused)
//   MIDNIGHT_ISSUER_SECRET_HEX=<64 hex>     issuer signing secret, never written anywhere
//   MIDNIGHT_WALLET_SEED=<64 hex>           fee-paying wallet; required on preview, genesis dev seed on undeployed
//   MIDNIGHT_PRIVATE_STATE_PASSWORD=<16+>   encrypts the issuer's private state store
//   MIDNIGHT_PROOF_SERVER_URL               defaults to the preset (http://127.0.0.1:6300)
//
// Writes docs/deployments/purchase-entitlement.<network>.json: network, contract address, deploy tx,
// block height, source commit, compiler artifact hashes. No secrets.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { endpointsFromEnv, type MidnightEndpoints } from '../src/index.js';
import {
  PurchaseEntitlementIssuerChain,
  assertSeedAllowed,
  buildChainProviders,
  buildSeedWallet,
  dustBalance,
  GENESIS_DEV_SEED,
  nightBalance,
  registerNightForDust,
} from '../src/chain/index.js';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const ALLOWED_NETWORKS = ['undeployed', 'preview'] as const;
type DeployNetwork = (typeof ALLOWED_NETWORKS)[number];

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') throw new Error(`${name} is required`);
  return value.trim();
}

function requireHex32(name: string): Uint8Array {
  const value = requireEnv(name);
  if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error(`${name} must be 32 bytes of hex`);
  return new Uint8Array(Buffer.from(value, 'hex'));
}

function resolveNetwork(): DeployNetwork {
  const value = process.env['MIDNIGHT_NETWORK_ID']?.trim() || 'undeployed';
  if (!(ALLOWED_NETWORKS as readonly string[]).includes(value)) {
    throw new Error(
      `MIDNIGHT_NETWORK_ID must be one of ${ALLOWED_NETWORKS.join(', ')}, got "${value}"`,
    );
  }
  return value as DeployNetwork;
}

async function sha256File(file: string): Promise<string | undefined> {
  try {
    return createHash('sha256')
      .update(await readFile(file))
      .digest('hex');
  } catch {
    return undefined;
  }
}

async function sourceCommit(): Promise<string> {
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot });
  return stdout.trim();
}

async function sourceDirty(): Promise<boolean> {
  const { stdout } = await execFileAsync(
    'git',
    ['status', '--porcelain', '--', 'contracts/purchase-entitlement'],
    {
      cwd: repoRoot,
    },
  );
  return stdout.trim() !== '';
}

function walletSeed(network: DeployNetwork): string {
  const explicit = process.env['MIDNIGHT_WALLET_SEED']?.trim();
  if (explicit === undefined || explicit === '') {
    if (network === 'undeployed') return GENESIS_DEV_SEED;
    throw new Error('MIDNIGHT_WALLET_SEED is required for preview');
  }
  return assertSeedAllowed(network, explicit);
}

async function main(): Promise<void> {
  const network = resolveNetwork();
  const endpoints: MidnightEndpoints = endpointsFromEnv({
    ...process.env,
    MIDNIGHT_NETWORK_ID: network,
  });
  const issuerSecretKey = requireHex32('MIDNIGHT_ISSUER_SECRET_HEX');
  const privateStatePassword = requireEnv('MIDNIGHT_PRIVATE_STATE_PASSWORD');
  if (privateStatePassword.length < 16) {
    throw new Error('MIDNIGHT_PRIVATE_STATE_PASSWORD must be at least 16 characters');
  }

  const wallet = await buildSeedWallet({ endpoints, seedHex: walletSeed(network) });
  await wallet.start();
  console.log(`wallet address (unshielded): ${wallet.getUnshieldedAddress()}`);
  await wallet.waitUntilSynced();

  if ((await nightBalance(wallet)) === 0n) {
    throw new Error(
      `wallet has no NIGHT on ${network}; fund ${wallet.getUnshieldedAddress()} from the faucet and retry`,
    );
  }
  if ((await dustBalance(wallet)) === 0n) {
    const txId = await registerNightForDust(wallet);
    console.log(`registered NIGHT for DUST generation: ${txId ?? 'nothing to register'}`);
    throw new Error('DUST is not yet generated; wait for it to accrue and re-run the deploy');
  }

  const providers = buildChainProviders({
    endpoints,
    wallet,
    privateStateStoreName: `purchase-entitlement-issuer-${network}`,
    privateStatePassword,
  });

  const { contractAddress, deployTx } = await PurchaseEntitlementIssuerChain.deploy({
    endpoints,
    providers,
    issuerSecretKey,
  });

  const managed = path.join(
    repoRoot,
    'contracts',
    'purchase-entitlement',
    'src',
    'managed',
    'purchase-entitlement',
  );
  const artifacts = {
    'compiler/contract-info.json': await sha256File(
      path.join(managed, 'compiler', 'contract-info.json'),
    ),
    'compiler/contract-manifest.json': await sha256File(
      path.join(managed, 'compiler', 'contract-manifest.json'),
    ),
  };

  const manifest = {
    networkId: network,
    contractAddress,
    deployTx,
    sourceCommit: await sourceCommit(),
    sourceDirty: await sourceDirty(),
    artifactSha256: artifacts,
    deployedAt: new Date().toISOString(),
  };

  const outDir = path.join(repoRoot, 'docs', 'deployments');
  await mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, `purchase-entitlement.${network}.json`);
  await writeFile(outFile, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`deployed purchase-entitlement on ${network}`);
  console.log(`  contract address: ${contractAddress}`);
  console.log(`  deploy tx: ${deployTx.txId} (block ${deployTx.blockHeight})`);
  console.log(`  manifest: ${path.relative(repoRoot, outFile)}`);
  await wallet.stop();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
