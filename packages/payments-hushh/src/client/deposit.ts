// Browser-safe buyer side: turn the server's pay instructions into the arguments of the vault's `deposit`
// circuit. Exactly upstream `VaultClient.sendTip`, except `rho` comes from the server instead of being
// drawn here, so the server-computed commitment is the one the merchant will look for.
//
// No Node imports. The caller (the "Pay with Hushh" island, next stage) supplies a connected DApp-connector
// wallet on the same network and calls `callTx.deposit(commitment, amount, ct)` with what this returns.
import { AppError } from '@veilcommerce/shared';

import * as Vault from '../../vendor/hushh-sdk/src/contracts/vault.js';
import { sealTip, type SealedNote } from '../../vendor/hushh-sdk/src/notes.js';
import { UINT64_MAX, isMainnetLike } from '../common/encoding.js';
import { payInstructionsSchema, type HushhPayInstructions } from '../common/pay-instructions.js';

export interface DepositCall {
  /** `deposit` argument 1: note commitment (Field). */
  readonly commitment: bigint;
  /** `deposit` argument 2: NIGHT base units (Uint<64>). */
  readonly amount: bigint;
  /** `deposit` argument 3: note sealed to the merchant's X25519 box key. */
  readonly ct: SealedNote;
}

/** Parse the JSON (object or string) the checkout API returned as `payInstructions`. */
export function parsePayInstructions(json: unknown): HushhPayInstructions {
  const value = typeof json === 'string' ? safeJsonParse(json) : json;
  const parsed = payInstructionsSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', 'invalid Hushh pay instructions', {
      details: { issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) },
    });
  }
  return parsed.data;
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new AppError('VALIDATION_FAILED', 'pay instructions are not valid JSON', { cause });
  }
}

/**
 * Refuse to pay unless the wallet is on exactly the invoice's network, and never on anything mainnet-like.
 * Wallet network ids are compared case-insensitively after trimming (`Undeployed` == `undeployed`).
 */
export function assertNetworkAllowed(walletNetworkId: string, invoiceNetworkId: string): void {
  const wallet = walletNetworkId.trim().toLowerCase();
  const invoice = invoiceNetworkId.trim().toLowerCase();
  if (isMainnetLike(wallet) || isMainnetLike(invoice)) {
    throw new AppError('FORBIDDEN', 'Hushh payments are testnet only; mainnet is refused', {
      details: { walletNetworkId: wallet, invoiceNetworkId: invoice },
    });
  }
  if (wallet === '' || wallet !== invoice) {
    throw new AppError('VALIDATION_FAILED', 'wallet network does not match the invoice network', {
      details: { walletNetworkId: wallet, invoiceNetworkId: invoice },
    });
  }
}

/**
 * Build the `deposit` call. Verifies the server's commitment really is `note_commitment(merchantTipPk, rho)`
 * (so a tampered instruction cannot make the buyer pay into a commitment nobody can claim) and that the
 * invoice has not expired by the caller's clock.
 */
export function buildDepositCall(
  instructions: HushhPayInstructions,
  opts: { now?: Date | undefined } = {},
): DepositCall {
  const { rho, amountBaseUnits: amount, merchantTipPk, merchantBoxPk } = instructions;
  if (amount <= 0n || amount > UINT64_MAX) {
    throw new AppError('VALIDATION_FAILED', 'amount must be 1 .. 2^64-1');
  }
  const now = opts.now ?? new Date();
  if (now.getTime() >= instructions.expiresAt.getTime()) {
    throw new AppError('GONE', 'this Hushh invoice has expired; request a new one');
  }
  const commitment = Vault.pureCircuits.note_commitment(merchantTipPk, rho);
  if (commitment !== instructions.commitment) {
    throw new AppError('VALIDATION_FAILED', 'commitment does not match merchantTipPk and rho');
  }
  const ct = sealTip({ rho, amount }, merchantBoxPk);
  return { commitment, amount, ct };
}
