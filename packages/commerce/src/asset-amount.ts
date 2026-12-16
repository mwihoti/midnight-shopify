/**
 * Decimals-per-asset lookup and the bigint-base-units <-> `payment_attempts` decimal-string
 * conversion (M3 design). `payment_attempts.expected_amount` / `settled_amount` are
 * `numeric(38,18)`; Postgres always reports a `numeric` column padded to its DECLARED scale (18),
 * not the number of digits a particular INSERT used, so the column alone cannot tell "10.000000"
 * (6 dp, USDC) apart from "10.00000000" (8 dp, BTC) after a round trip. Decimals is a property of
 * the ASSET, not of one row, so it is looked up here instead of carried as a column.
 *
 * Deliberately duck-typed rather than importing `AssetAmount` from `@veilcommerce/payments`: this
 * package (`@veilcommerce/commerce`) has no dependency on `@veilcommerce/payments` today and one
 * row of shape duplication does not justify adding an edge both `apps/api` and `apps/worker`
 * would then have to keep acyclic.
 */
import { AppError, decimalToMinor, minorToDecimal } from '@veilcommerce/shared';

export interface AssetAmountLike {
  readonly asset: string;
  readonly network: string;
  readonly amountBaseUnits: bigint;
  readonly decimals: number;
}

/** Every asset the M3 adapters settle. Extend here, never by storing decimals per row. */
export const ASSET_DECIMALS: Readonly<Record<string, number>> = {
  USDC: 6,
  NIGHT: 6,
};

export function decimalsForAsset(asset: string): number {
  const decimals = ASSET_DECIMALS[asset.toUpperCase()];
