// End-to-end proof of the `hushh` PaymentAdapter on a Hushh LOCALNET with REAL proofs (proof server),
// a real Midnight node and a real indexer. Not part of `pnpm test`; run with
//   pnpm --filter @veilcommerce/payments-hushh e2e:env:up && pnpm --filter @veilcommerce/payments-hushh e2e:local
//
// Scenario (every check exits non-zero on failure):
//   1. compile:zk if prover keys are missing; deploy night_registry (random attester) + hushh_vault
//   2. MERCHANT registers `store-<run>.night` (real proof)
//   3. ADAPTER (real indexer reader) quotes a $5.00 order -> 5 NIGHT, server-chosen rho, invoice handle
//   4. BUYER (genesis dev wallet) builds the deposit from the pay instructions and calls `deposit` (real proof)
//   5. watchInvoice polls the adapter until `settled`; asserts final + settlementRefs = [commitmentHex]
//   6. NEGATIVE: second invoice, buyer deposits HALF -> adapter reports exception / partial
//   7. MERCHANT scans the inbox, finds the 5 NIGHT tip, claims it (real proof): NIGHT +5_000_000 exactly
//   8. second claim of the same tip is rejected
//   9. RECOVERY: the partial tip is claimed from providerData.rhoHex + tipKey only (no inbox scan)
//
// TESTNET ONLY: localnet NIGHT has no monetary value. The genesis seed is a public dev seed.
import type { InvoiceInput } from '@veilcommerce/payments';

import { HUSHH_TOOLCHAIN } from '../src/index.js';
import {
  assertNetworkAllowed,
  buildDepositCall,
  parsePayInstructions,
} from '../src/client/index.js';
import { hexToField } from '../src/common/encoding.js';
import {
  HUSHH_TESTNET_LABEL,
  createHushhAdapter,
  createIndexerStateReader,
  createInMemoryHushhAccountResolver,
  watchInvoice,
  type HushhAdapter,
} from '../src/server/index.js';
import { attesterPublicKey, newAttesterSecret } from '../vendor/hushh-sdk/src/attestation.js';
import { RegistryClient, VaultClient } from '../vendor/hushh-sdk/src/client.js';
import { randomBytes32 } from '../vendor/hushh-sdk/src/hex.js';
import { deriveKeys } from '../vendor/hushh-sdk/src/keys.js';
import { commitmentHex, sealTip } from '../vendor/hushh-sdk/src/notes.js';
import { holder, type NoteSecret } from '../vendor/hushh-sdk/src/witnesses.js';
import {
  DEPLOYMENT_FILE,
  compiledRegistry,
  compiledVault,
  connectVaultDepositHandle,
  ensureZkKeys,
  txIdOf,
  writeDeployment,
} from './contracts.js';
import { check, log, seconds, step } from './log.js';
import {
  GENESIS_DEV_SEED,
  LOCALNET,
  createProviders,
  createWallet,
  nightBalance,
  registryZkPath,
  syncWallet,
  userAddressBech32,
  userAddressBytes,
  vaultZkPath,
  waitForBalanceChange,
} from './wallet.js';

const IMAGES = {
  node: 'midnightntwrk/midnight-node:2.1.101',
  indexer: 'midnightntwrk/indexer-standalone:4.4.101',
  proofServer: 'midnightntwrk/proof-server:9.0.2',
} as const;
const ACCOUNT_REF = 'acct_store';
const PRICE_MINOR = 500n; // $5.00
const EXPECTED_NIGHT = 5_000_000n; // 5 NIGHT at 1 NIGHT per 1.00 USD
const INVOICE_TTL_MS = 30 * 60 * 1000;

async function probeServices() {
  const version = await fetch(`${LOCALNET.proofServer}/version`).then((r) => r.text());
  const indexer = await fetch(LOCALNET.indexer, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: '{ __typename }' }),
  });
  if (!indexer.ok) throw new Error(`indexer GraphQL answered ${indexer.status}`);
  const header = await fetch(LOCALNET.node, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'chain_getHeader', params: [] }),
  }).then((r) => r.json() as Promise<{ result?: { number?: string } }>);
  return { proofServerVersion: version.trim(), height: parseInt(header.result?.number ?? '0', 16) };
}

function invoiceInput(run: string, n: number, now: Date): InvoiceInput {
  return {
    accountRef: ACCOUNT_REF,
    orderId: `00000000-0000-4000-8000-${run.padStart(8, '0')}${String(n).padStart(4, '0')}`,
    paymentAttemptId: `00000000-0000-4000-8000-${run.padStart(8, '0')}${String(n + 100).padStart(4, '0')}`,
    priceCurrency: 'USD',
    priceAmountMinor: PRICE_MINOR,
    expected: { asset: 'NIGHT', network: 'midnight-undeployed', amountBaseUnits: 0n, decimals: 6 },
    expiresAt: new Date(now.getTime() + INVOICE_TTL_MS),
    returnUrl: 'http://localhost:3000/return',
    cancelUrl: 'http://localhost:3000/cancel',
    description: `e2e order ${n}`,
  };
}

async function main(): Promise<void> {
  const run = Date.now().toString(36).slice(-6);
  log(`hushh localnet e2e run=${run} ${HUSHH_TESTNET_LABEL}`);
  log(
    `versions: compact ${HUSHH_TOOLCHAIN.compact} (language ${HUSHH_TOOLCHAIN.language}) / compact-runtime ` +
      `${HUSHH_TOOLCHAIN.compactRuntime} / midnight-js ${HUSHH_TOOLCHAIN.midnightJs} / ledger-v9 ${HUSHH_TOOLCHAIN.ledger} / node.js ${process.version}`,
  );
  log(`images: ${IMAGES.node}, ${IMAGES.indexer}, ${IMAGES.proofServer}`);

  const probe = await step('probe localnet services', probeServices);
  log(`  proof server version ${probe.proofServerVersion}; node at block ${probe.height}`);

  const keys = ensureZkKeys(log);
  log(keys.compiled ? `  compiled with keys in ${seconds(keys.ms)}` : '  prover keys present');

  // ── Wallet (genesis dev seed) ──────────────────────────────────────────────────────────────────────
  const seed = process.env.HUSHH_E2E_SEED ?? GENESIS_DEV_SEED;
  const walletCtx = await step('start + sync genesis dev wallet', async () => {
    const ctx = await createWallet(seed);
    await syncWallet(ctx);
    return ctx;
  });
  const walletAddress = userAddressBech32(walletCtx);
  const balance0 = await nightBalance(walletCtx);
  log(`  wallet ${walletAddress}`);
  log(`  NIGHT balance ${balance0} base units`);
  check(balance0 >= 2n * EXPECTED_NIGHT, 'genesis wallet holds enough NIGHT for two deposits');

  // ── Deploy ─────────────────────────────────────────────────────────────────────────────────────────
  const attesterPk = attesterPublicKey(newAttesterSecret()); // never linked: socials are out of scope
  // One holder shared by the compiled contract's witnesses and the client that fills it per call.
  const registrySecret = holder<Uint8Array>();
  const registry = await step('deploy night_registry (real proof)', async () =>
    RegistryClient.deploy(
      await createProviders(walletCtx, registryZkPath),
      compiledRegistry(registrySecret),
      registrySecret,
      attesterPk,
    ),
  );
  log(`  registry ${registry.address}`);
  const vaultSecret = holder<NoteSecret>();
  const vaultProviders = await createProviders(walletCtx, vaultZkPath);
  const vault = await step('deploy hushh_vault (real proof)', () =>
    VaultClient.deploy(vaultProviders, compiledVault(vaultSecret), vaultSecret),
  );
  log(`  vault    ${vault.address}`);
  writeDeployment({
    network: 'local',
    networkId: 'undeployed',
    vault: vault.address,
    registry: registry.address,
    attesterPk: { x: attesterPk.x.toString(), y: attesterPk.y.toString() },
    deployedAt: new Date().toISOString(),
    toolchain: {
      compact: HUSHH_TOOLCHAIN.compact,
      compactRuntime: HUSHH_TOOLCHAIN.compactRuntime,
      midnightJs: HUSHH_TOOLCHAIN.midnightJs,
    },
  });
  log(`  wrote ${DEPLOYMENT_FILE}`);

  // ── Merchant passport ──────────────────────────────────────────────────────────────────────────────
  const merchant = deriveKeys(randomBytes32()); // merchant-owned; the platform never sees this
  const storeName = `store-${run}`;
  const regTx = await step(`merchant registers ${storeName}.night (real proof)`, () =>
    registry.register(storeName, merchant),
  );
  log(`  tx ${regTx.txId}`);

  // ── Adapter over the REAL indexer ──────────────────────────────────────────────────────────────────
  const reader = createIndexerStateReader({
    queryURL: LOCALNET.indexer,
    subscriptionURL: LOCALNET.indexerWS,
  });
  const adapter: HushhAdapter = createHushhAdapter({
    network: { networkId: 'undeployed', vault: vault.address, registry: registry.address },
    reader,
    accounts: createInMemoryHushhAccountResolver({
      [ACCOUNT_REF]: { recipient: storeName, nightPerCurrencyUnit: '1', displayName: 'E2E Store' },
    }),
  });

  const invoice1 = await step('adapter.createInvoice($5.00 -> 5 NIGHT)', () =>
    adapter.createInvoice(invoiceInput(run, 1, new Date()), `idem-${run}-1`),
  );
  check(invoice1.expected.amountBaseUnits === EXPECTED_NIGHT, 'quote is 5_000_000 base units');
  check(invoice1.payTo?.address === 'E2E Store', 'payTo shows the merchant display name');
  const ins1 = parsePayInstructions(invoice1.payInstructions);
  log(`  handle ${invoice1.providerInvoiceId}`);
  log(`  commitment ${ins1.commitmentHex}`);
  check(
    ins1.merchantTipPk === merchant.tipPk,
    'instructions carry the merchant tipPk from the registry',
  );
  check(
    (await adapter.getInvoice(ACCOUNT_REF, invoice1.providerInvoiceId)).state === 'pending',
    'invoice is pending before any deposit',
  );

  // ── Buyer deposit (real proof) with the watcher already polling ────────────────────────────────────
  const buyerVault = await connectVaultDepositHandle(
    vaultProviders,
    compiledVault(holder<NoteSecret>()),
    vault.address,
  );
  assertNetworkAllowed(LOCALNET.networkId, ins1.networkId);
  const call1 = buildDepositCall(ins1);
  check(call1.amount === EXPECTED_NIGHT, 'deposit call amount equals the quote');

  const tWatch = Date.now();
  let settledAt = 0;
  const watching = watchInvoice({
    adapter,
    accountRef: ACCOUNT_REF,
    invoiceId: invoice1.providerInvoiceId,
    intervalMs: 1_000,
    maxIntervalMs: 5_000,
    deadline: new Date(tWatch + 5 * 60 * 1000),
    onUpdate: (s) => {
      if (s.state === 'settled' && settledAt === 0) settledAt = Date.now();
    },
  });
  const tDeposit = Date.now();
  const dep1 = await step('buyer deposits 5 NIGHT under the server commitment (real proof)', () =>
    buyerVault.callTx.deposit(call1.commitment, call1.amount, call1.ct),
  );
  const depositReturnedAt = Date.now();
  log(`  tx ${txIdOf(dep1)}`);
  const watched = await step('watchInvoice until settled', () => watching);
  check(watched.timedOut === false, 'watcher ended by a terminal state, not the deadline');
  check(watched.status.state === 'settled', `state is settled (got ${watched.status.state})`);
  check(watched.status.final === true, 'settled is final');
  check(
    JSON.stringify(watched.status.settlementRefs) === JSON.stringify([ins1.commitmentHex]),
    'settlementRefs = [commitmentHex]',
  );
  check(
    watched.status.received?.amountBaseUnits === EXPECTED_NIGHT,
    'received 5_000_000 base units',
  );
  log(
    `  polls ${watched.polls}; deposit call ${seconds(depositReturnedAt - tDeposit)}; ` +
      `settled observed ${seconds(settledAt - tDeposit)} after submission started ` +
      `(${seconds(settledAt - depositReturnedAt)} after the call returned)`,
  );

  // ── NEGATIVE: half payment -> exception / partial ──────────────────────────────────────────────────
  const invoice2 = await step('adapter.createInvoice (second order)', () =>
    adapter.createInvoice(invoiceInput(run, 2, new Date()), `idem-${run}-2`),
  );
  const ins2 = parsePayInstructions(invoice2.payInstructions);
  const call2 = buildDepositCall(ins2);
  const half = call2.amount / 2n;
  const halfCt = sealTip({ rho: ins2.rho, amount: half }, ins2.merchantBoxPk);
  const dep2 = await step('buyer deposits only HALF (2.5 NIGHT) under the second commitment', () =>
    buyerVault.callTx.deposit(call2.commitment, half, halfCt),
  );
  log(`  tx ${txIdOf(dep2)}`);
  const partial = await adapter.inspectInvoice(ACCOUNT_REF, invoice2.providerInvoiceId);
  check(
    partial.status.state === 'exception',
    `half payment -> exception (got ${partial.status.state})`,
  );
  check(partial.classification.reason === 'partial', 'classification reason is partial');
  check(partial.status.received?.amountBaseUnits === half, 'received shows the half amount');

  // ── Merchant: inbox scan + claim (real proof) ──────────────────────────────────────────────────────
  const inbox = await step('merchant scans the vault inbox', () => vault.inbox(merchant));
  const tip1 = inbox.find((t) => t.commitment === call1.commitment);
  check(tip1 !== undefined, 'inbox scan finds the first tip');
  check(tip1!.amount === EXPECTED_NIGHT && !tip1!.claimed, 'first tip: 5 NIGHT, unclaimed');
  check(
    inbox.some((t) => t.commitment === call2.commitment && t.amount === half),
    'inbox scan also finds the half tip (amount from the ledger, not the ciphertext)',
  );
  const recipient = userAddressBytes(walletCtx);
  const before = await nightBalance(walletCtx);
  const claim1 = await step('merchant claims the 5 NIGHT tip to the wallet (real proof)', () =>
    vault.claim(tip1!, merchant.tipKey, recipient),
  );
  log(`  tx ${claim1.txId}`);
  const after = await step('wait for the wallet NIGHT balance to change', () =>
    waitForBalanceChange(walletCtx, before),
  );
  check(
    after - before === EXPECTED_NIGHT,
    `NIGHT rose by exactly 5_000_000 (${before} -> ${after}; fees are DUST)`,
  );
  const afterClaim = await adapter.inspectInvoice(ACCOUNT_REF, invoice1.providerInvoiceId);
  check(afterClaim.status.state === 'settled', 'adapter still reports settled after the claim');
  check(afterClaim.classification.claimed === true, 'adapter sees the tip as claimed');

  let rejected = false;
  try {
    await vault.claim(tip1!, merchant.tipKey, recipient);
  } catch (error) {
    rejected = true;
    log(
      `  second claim rejected: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
    );
  }
  check(rejected, 'second claim of the same tip is rejected');

  // ── RECOVERY: claim from providerData.rhoHex + tipKey only ─────────────────────────────────────────
  const rhoHex = invoice2.providerData?.['rhoHex'];
  check(typeof rhoHex === 'string', 'providerData carries rhoHex');
  const before2 = await nightBalance(walletCtx);
  const claim2 = await step(
    'recovery: claim the partial tip with rho + tipKey only (no inbox scan)',
    () => vault.claim({ rho: hexToField(rhoHex as string) }, merchant.tipKey, recipient),
  );
  log(`  tx ${claim2.txId}`);
  const after2 = await waitForBalanceChange(walletCtx, before2);
  check(after2 - before2 === half, `NIGHT rose by the partial amount (${before2} -> ${after2})`);
  const partialClaimed = await adapter.inspectInvoice(ACCOUNT_REF, invoice2.providerInvoiceId);
  check(partialClaimed.classification.claimed === true, 'partial tip is now claimed on-chain');
  check(
    partialClaimed.status.state === 'exception',
    'partial invoice stays an exception for the merchant',
  );

  const ledger = await vault.ledger();
  log(
    `vault tips=${ledger.tip_count} balance=${ledger.vault_balance}; final wallet NIGHT ${after2}`,
  );
  log(
    `commitments: ${commitmentHex(call1.commitment)} (settled+claimed), ${commitmentHex(call2.commitment)} (partial+claimed)`,
  );
  log('ALL CHECKS PASSED');

  await reader.dispose();
  await walletCtx.wallet.stop();
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    // `check`/`fail` already printed CHECK FAILED lines; anything else gets its stack.
    if (!(error instanceof Error && error.message.startsWith('CHECK FAILED'))) {
      process.stderr.write(
        `E2E ERROR: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      );
    }
    process.stderr.write('E2E FAILED\n');
    process.exit(1);
  },
);
