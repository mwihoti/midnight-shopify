// Compiled contracts (our Compact 0.36.1 build), ZK key presence, the deployment file and the raw vault
// handle the buyer deposits through. Ported from upstream midnight/src/node/contracts.ts; the attester key
// is NOT persisted here: the e2e never links socials/emails, so a random attester per deploy is enough.
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { findDeployedContract } from '@midnightntwrk/midnight-js-contracts';
import type { MidnightProviders } from '@midnightntwrk/midnight-js-types';

import * as sdk from '../vendor/hushh-sdk/src/compiled.js';
import type { SealedNote } from '../vendor/hushh-sdk/src/notes.js';
import type { Holder, NoteSecret } from '../vendor/hushh-sdk/src/witnesses.js';
import { packageRoot, registryZkPath, vaultZkPath } from './wallet.js';

export const DEPLOYMENTS_DIR = path.join(packageRoot, 'e2e', 'deployments');
export const DEPLOYMENT_FILE = path.join(DEPLOYMENTS_DIR, 'local.json');

export function compiledVault(secret: Holder<NoteSecret>) {
  return sdk.compiledVault(secret, vaultZkPath);
}

export function compiledRegistry(secret: Holder<Uint8Array>) {
  return sdk.compiledRegistry(secret, registryZkPath);
}

export interface Deployment {
  network: 'local';
  networkId: 'undeployed';
  vault: string;
  registry: string;
  attesterPk: { x: string; y: string };
  deployedAt: string;
  toolchain: { compact: string; compactRuntime: string; midnightJs: string };
}

export function writeDeployment(d: Deployment): void {
  fs.mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
  fs.writeFileSync(DEPLOYMENT_FILE, `${JSON.stringify(d, null, 2)}\n`);
}

/** Real proofs need prover keys: run scripts/compile.mjs (full, with keys) when any keys/ dir is missing. */
export function ensureZkKeys(onCompile: (line: string) => void): { compiled: boolean; ms: number } {
  const circuits: Array<[string, string[]]> = [
    [vaultZkPath, ['deposit', 'claim']],
    [registryZkPath, ['register_name']],
  ];
  const missing = circuits.some(([dir, names]) =>
    names.some((n) => !fs.existsSync(path.join(dir, 'keys', `${n}.prover`))),
  );
  if (!missing) return { compiled: false, ms: 0 };
  onCompile('prover keys missing: running `node scripts/compile.mjs` (Compact 0.36.1, with keys)');
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(packageRoot, 'scripts', 'compile.mjs')], {
    cwd: packageRoot,
    encoding: 'utf8',
  });
  for (const line of `${r.stdout}${r.stderr}`.split('\n')) if (line.trim()) onCompile(`  ${line}`);
  if (r.status !== 0) throw new Error(`compile.mjs failed (exit ${r.status})`);
  return { compiled: true, ms: Date.now() - t0 };
}

/** Transaction data midnight-js returns from a circuit call (only the fields the e2e reads). */
export interface CallResult {
  public: { txId?: string; transactionHash?: string; blockHeight?: number | bigint };
}

/** The vault's `deposit` as the BUYER calls it (upstream VaultClient hides its handle; we need rho from the server). */
export interface VaultDepositHandle {
  callTx: {
    deposit(commitment: bigint, amount: bigint, ct: SealedNote): Promise<CallResult>;
  };
}

export async function connectVaultDepositHandle(
  providers: MidnightProviders,
  compiled: ReturnType<typeof compiledVault>,
  address: string,
): Promise<VaultDepositHandle> {
  // Same options as the vendored client's deployOrFind; the generated contract type is loosely typed, so
  // narrow the handle to the one circuit the buyer needs.
  const found: unknown = await (
    findDeployedContract as unknown as (p: unknown, o: unknown) => Promise<unknown>
  )(providers, {
    contractAddress: address,
    compiledContract: compiled,
    privateStateId: 'hushh-vault-buyer',
    initialPrivateState: {},
  });
  return found as VaultDepositHandle;
}

export function txIdOf(r: CallResult): string {
  const id = r.public.txId ?? r.public.transactionHash;
  if (!id) throw new Error('circuit call returned without a transaction id');
  return id;
}
