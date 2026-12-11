// Buyer-facing pay instructions: the exact JSON shape the server puts on `Invoice.payInstructions` and the
// browser island parses. All values are strings (Invoice.payInstructions is Record<string, string>).
//
// Nothing here is secret: `rho` lets the buyer build the deposit (in plain Hushh the sender generates it)
// and cannot claim anything without the merchant's tip secret key.
import { z } from 'zod';

import {
  NIGHT_ASSET,
  NIGHT_DECIMALS,
  UINT64_MAX,
  hexToBytesExact,
  hexToField,
  isMainnetLike,
} from './encoding.js';

export const HUSHH_PAY_INSTRUCTIONS_VERSION = 'hushh-pay-v1';
/** Buyer-facing label that must accompany every Hushh payment surface. */
export const HUSHH_TESTNET_LABEL = 'TESTNET · NIGHT has no monetary value';

const hex64 = z.string().regex(/^[0-9a-f]{64}$/, 'expected 64 lower-case hex characters');
// One refine (zod 4 keeps running later checks after a failed regex, so BigInt() must be guarded).
const uint64String = z
  .string()
  .refine(
    (s) => /^(0|[1-9]\d*)$/.test(s) && BigInt(s) > 0n && BigInt(s) <= UINT64_MAX,
    'amount must be a canonical integer string in 1 .. 2^64-1',
  );
const networkIdString = z
  .string()
  .min(1)
  .max(32)
  .refine((id) => !isMainnetLike(id), 'mainnet networks are refused')
  .refine(
    (id) => id === 'undeployed' || id === 'preprod',
    'Hushh runs on undeployed | preprod only',
  );

/** Wire schema: every field is a string. */
export const payInstructionsWireSchema = z
  .object({
    version: z.literal(HUSHH_PAY_INSTRUCTIONS_VERSION),
    networkId: networkIdString,
    vaultAddress: hex64,
    registryAddress: hex64,
    commitmentHex: hex64,
    rhoHex: hex64,
    amountBaseUnits: uint64String,
    asset: z.literal(NIGHT_ASSET),
    decimals: z.literal(String(NIGHT_DECIMALS)),
    merchantTipPk: hex64,
    merchantBoxPkHex: hex64,
    merchantName: z.string().min(1).max(64),
    expiresAt: z.iso.datetime(),
    label: z.literal(HUSHH_TESTNET_LABEL),
  })
  .strict();

export type HushhPayInstructionsWire = z.infer<typeof payInstructionsWireSchema>;

/** Typed view the browser island works with. */
export interface HushhPayInstructions {
  readonly version: typeof HUSHH_PAY_INSTRUCTIONS_VERSION;
  readonly networkId: 'undeployed' | 'preprod';
  readonly vaultAddress: string;
  readonly registryAddress: string;
  readonly commitment: bigint;
  readonly commitmentHex: string;
  readonly rho: bigint;
  readonly rhoHex: string;
  readonly amountBaseUnits: bigint;
  readonly asset: typeof NIGHT_ASSET;
  readonly decimals: typeof NIGHT_DECIMALS;
  readonly merchantTipPk: bigint;
  readonly merchantBoxPk: Uint8Array;
  readonly merchantName: string;
  readonly expiresAt: Date;
  readonly label: typeof HUSHH_TESTNET_LABEL;
}

export const payInstructionsSchema = payInstructionsWireSchema.transform(
  (w): HushhPayInstructions => ({
    version: w.version,
    networkId: w.networkId as 'undeployed' | 'preprod',
    vaultAddress: w.vaultAddress,
    registryAddress: w.registryAddress,
    commitment: hexToField(w.commitmentHex),
    commitmentHex: w.commitmentHex,
    rho: hexToField(w.rhoHex),
    rhoHex: w.rhoHex,
    amountBaseUnits: BigInt(w.amountBaseUnits),
    asset: NIGHT_ASSET,
    decimals: NIGHT_DECIMALS,
    merchantTipPk: hexToField(w.merchantTipPk),
    merchantBoxPk: hexToBytesExact(w.merchantBoxPkHex, 32),
    merchantName: w.merchantName,
    expiresAt: new Date(w.expiresAt),
    label: w.label,
  }),
);
