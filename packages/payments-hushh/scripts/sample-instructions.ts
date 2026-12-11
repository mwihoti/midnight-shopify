// Prints a VALID sample of the buyer-facing pay instructions JSON (`Invoice.payInstructions`) for the
// apps/web developer preview (/dev/hushh-pay) and its Playwright spec.
//
//   pnpm --filter @veilcommerce/payments-hushh sample:instructions
//
// Deterministic: a fixed merchant passport seed and a fixed rho, so the commitment is reproducible
// (`note_commitment(merchantTipPk, rho)` through our compiled vault). The vault/registry addresses are the
// upstream Hushh `undeployed` deployment, which is only meaningful for THEIR localnet volume: the sample is
// for exercising the island UI, not for paying anybody. The merchant secret below is public by construction
// and must never be used as a real passport.
import { DEPLOYMENTS } from '../vendor/hushh-sdk/src/networks.generated.js';
import * as Vault from '../vendor/hushh-sdk/src/contracts/vault.js';
import { deriveKeys } from '../vendor/hushh-sdk/src/keys.js';
import { bytesToHex, fieldToHex } from '../src/common/encoding.js';
import {
  HUSHH_PAY_INSTRUCTIONS_VERSION,
  HUSHH_TESTNET_LABEL,
  payInstructionsWireSchema,
} from '../src/common/pay-instructions.js';

const SAMPLE_MERCHANT_SEED = new Uint8Array(32).fill(0x5a); // PUBLIC sample seed, not a real passport
const SAMPLE_RHO = 0x0a1b_2c3d_4e5f_6071_8293_a4b5_c6d7_e8f9_0a1b_2c3d_4e5f_6071_8293_a4b5_c6d7_e8n;
const SAMPLE_AMOUNT = 5_000_000n; // 5 NIGHT

const merchant = deriveKeys(SAMPLE_MERCHANT_SEED);
const commitment = Vault.pureCircuits.note_commitment(merchant.tipPk, SAMPLE_RHO);
const network = DEPLOYMENTS.undeployed;

const sample = payInstructionsWireSchema.parse({
  version: HUSHH_PAY_INSTRUCTIONS_VERSION,
  networkId: 'undeployed',
  vaultAddress: network.vault,
  registryAddress: network.registry,
  commitmentHex: fieldToHex(commitment),
  rhoHex: fieldToHex(SAMPLE_RHO),
  amountBaseUnits: SAMPLE_AMOUNT.toString(),
  asset: 'NIGHT',
  decimals: '6',
  merchantTipPk: fieldToHex(merchant.tipPk),
  merchantBoxPkHex: bytesToHex(merchant.boxPublicKey),
  merchantName: 'sample-store.night',
  expiresAt: '2030-01-01T00:00:00.000Z',
  label: HUSHH_TESTNET_LABEL,
});

process.stdout.write(`${JSON.stringify(sample, null, 2)}\n`);
