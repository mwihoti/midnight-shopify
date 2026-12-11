import { isAppError } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import * as Vault from '../../vendor/hushh-sdk/src/contracts/vault.js';
import { randomBytes32 } from '../../vendor/hushh-sdk/src/hex.js';
import { deriveKeys } from '../../vendor/hushh-sdk/src/keys.js';
import { openTip } from '../../vendor/hushh-sdk/src/notes.js';
import {
  HUSHH_TESTNET_LABEL,
  assertNetworkAllowed,
  buildDepositCall,
  bytesToHex,
  fieldToHex,
  parsePayInstructions,
} from '../../src/client/index.js';

const merchant = deriveKeys(randomBytes32());
const RHO = 0x1234_5678_9abc_def0_1111_2222_3333_4444_5555_6666_7777_8888_9999_aaaa_bbn;
const AMOUNT = 2_500_000n;
const COMMITMENT = Vault.pureCircuits.note_commitment(merchant.tipPk, RHO);
const EXPIRES = '2030-01-01T00:30:00.000Z';
const NOW = new Date('2030-01-01T00:00:00Z');

const wire = () => ({
  version: 'hushh-pay-v1',
  networkId: 'undeployed',
  vaultAddress: 'a'.repeat(64),
  registryAddress: 'b'.repeat(64),
  commitmentHex: fieldToHex(COMMITMENT),
  rhoHex: fieldToHex(RHO),
  amountBaseUnits: AMOUNT.toString(),
  asset: 'NIGHT',
  decimals: '6',
  merchantTipPk: fieldToHex(merchant.tipPk),
  merchantBoxPkHex: bytesToHex(merchant.boxPublicKey),
  merchantName: 'shop.night',
  expiresAt: EXPIRES,
  label: HUSHH_TESTNET_LABEL,
});

const codeOf = (fn: () => unknown) => {
  try {
    fn();
    return undefined;
  } catch (e) {
    return isAppError(e) ? e.code : 'other';
  }
};

describe('parsePayInstructions', () => {
  it('parses an object or a JSON string into typed instructions', () => {
    const fromObject = parsePayInstructions(wire());
    const fromJson = parsePayInstructions(JSON.stringify(wire()));
    for (const ins of [fromObject, fromJson]) {
      expect(ins.commitment).toBe(COMMITMENT);
      expect(ins.rho).toBe(RHO);
      expect(ins.amountBaseUnits).toBe(AMOUNT);
      expect(ins.merchantTipPk).toBe(merchant.tipPk);
      expect(Array.from(ins.merchantBoxPk)).toEqual(Array.from(merchant.boxPublicKey));
      expect(ins.expiresAt.toISOString()).toBe(EXPIRES);
      expect(ins.networkId).toBe('undeployed');
      expect(ins.decimals).toBe(6);
    }
  });

  it.each([
    ['unknown field', { extra: '1' }],
    ['other version', { version: 'hushh-pay-v2' }],
    ['mainnet network', { networkId: 'mainnet' }],
    ['preview network', { networkId: 'preview' }],
    ['upper-case hex', { rhoHex: fieldToHex(RHO).toUpperCase() }],
    ['short commitment', { commitmentHex: 'ab' }],
    ['zero amount', { amountBaseUnits: '0' }],
    ['amount > u64', { amountBaseUnits: '18446744073709551616' }],
    ['float amount', { amountBaseUnits: '1.5' }],
    ['wrong asset', { asset: 'USDC' }],
    ['wrong decimals', { decimals: '8' }],
    ['bad date', { expiresAt: 'tomorrow' }],
    ['wrong label', { label: 'mainnet money' }],
    ['box pk 31 bytes', { merchantBoxPkHex: 'ab'.repeat(31) }],
  ])('rejects %s', (_label, patch) => {
    expect(codeOf(() => parsePayInstructions({ ...wire(), ...patch }))).toBe('VALIDATION_FAILED');
  });

  it('rejects invalid JSON text and non-objects', () => {
    expect(codeOf(() => parsePayInstructions('{nope'))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => parsePayInstructions(null))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => parsePayInstructions(42))).toBe('VALIDATION_FAILED');
  });
});

describe('assertNetworkAllowed', () => {
  it('accepts an exact (case-insensitive) match on a test network', () => {
    expect(() => assertNetworkAllowed('undeployed', 'undeployed')).not.toThrow();
    expect(() => assertNetworkAllowed(' Preprod ', 'preprod')).not.toThrow();
  });

  it('refuses mismatches and anything mainnet-like', () => {
    expect(codeOf(() => assertNetworkAllowed('preprod', 'undeployed'))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => assertNetworkAllowed('', 'undeployed'))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => assertNetworkAllowed('mainnet', 'mainnet'))).toBe('FORBIDDEN');
    expect(codeOf(() => assertNetworkAllowed('MAINNET', 'undeployed'))).toBe('FORBIDDEN');
    expect(codeOf(() => assertNetworkAllowed('undeployed', 'midnight-mainnet'))).toBe('FORBIDDEN');
  });
});

describe('buildDepositCall', () => {
  it('seals (rho, amount) to the merchant box key under the server commitment', () => {
    const call = buildDepositCall(parsePayInstructions(wire()), { now: NOW });
    expect(call.commitment).toBe(COMMITMENT);
    expect(call.amount).toBe(AMOUNT);
    expect(call.ct.epk).toHaveLength(32);
    expect(call.ct.nonce).toHaveLength(24);
    expect(call.ct.box).toHaveLength(64);
    // Only the merchant can open it, and it carries the server rho.
    expect(openTip(call.ct, merchant.boxSecretKey)).toEqual({ amount: AMOUNT, rho: RHO });
    expect(openTip(call.ct, deriveKeys(randomBytes32()).boxSecretKey)).toBeNull();
    // Fresh ephemeral key each time.
    const again = buildDepositCall(parsePayInstructions(wire()), { now: NOW });
    expect(bytesToHex(again.ct.epk)).not.toBe(bytesToHex(call.ct.epk));
  });

  it('refuses a commitment that does not match merchantTipPk + rho (tampered instructions)', () => {
    const tampered = parsePayInstructions({
      ...wire(),
      commitmentHex: fieldToHex(COMMITMENT + 1n),
    });
    expect(codeOf(() => buildDepositCall(tampered, { now: NOW }))).toBe('VALIDATION_FAILED');
    const otherKey = parsePayInstructions({
      ...wire(),
      merchantTipPk: fieldToHex(deriveKeys(randomBytes32()).tipPk),
    });
    expect(codeOf(() => buildDepositCall(otherKey, { now: NOW }))).toBe('VALIDATION_FAILED');
  });

  it('refuses an expired invoice (GONE) by the caller clock', () => {
    const ins = parsePayInstructions(wire());
    expect(codeOf(() => buildDepositCall(ins, { now: new Date(EXPIRES) }))).toBe('GONE');
    expect(() => buildDepositCall(ins, { now: new Date(Date.parse(EXPIRES) - 1) })).not.toThrow();
  });
});
