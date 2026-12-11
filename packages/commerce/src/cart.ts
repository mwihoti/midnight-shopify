/**
 * Cart total computation (plan section 6 step 1 and section 10 unit tests: cart totals, amount
 * rounding). Pure, exact integer arithmetic on bigint minor units. The server always recomputes
 * totals from current product versions; client-supplied totals are never trusted.
 *
 * Everything beyond totals (checkout orchestration, order snapshots, idempotency) is M3.
 */
import {
  AppError,
  type MinorUnits,
  multiplyMinor,
  parseMinorUnits,
  sumMinor,
} from '@veilcommerce/shared';

export interface CartLineInput {
  /** Product id (UUID). */
  readonly productId: string;
  /** Store the product belongs to; every line must share the cart's store. */
  readonly storeId: string;
  /** Current unit price snapshot in minor units. */
  readonly unitPriceMinor: bigint | number | string;
  /** ISO 4217 code of the unit price; must match the store currency. */
  readonly currency: string;
  readonly quantity: number;
  /** Only published products may be purchased. */
  readonly published: boolean;
}

export interface CartLineTotal {
  readonly productId: string;
  readonly unitPriceMinor: MinorUnits;
  readonly quantity: number;
  readonly lineTotalMinor: MinorUnits;
}

export interface CartTotal {
  readonly storeId: string;
  readonly currency: string;
  readonly lines: readonly CartLineTotal[];
  readonly subtotalMinor: MinorUnits;
  /** Reserved for future fees/discounts; always 0 in the MVP so totals are auditable. */
  readonly adjustmentsMinor: MinorUnits;
  readonly totalMinor: MinorUnits;
  readonly itemCount: number;
}

export const MAX_CART_LINES = 100;
export const MAX_LINE_QUANTITY = 10_000;

/**
 * Compute the cart total for one store. Throws `AppError` with `VALIDATION_FAILED` on empty carts,
 * `TENANT_SCOPE_VIOLATION` on cross-store lines and `UNPROCESSABLE` for unpublished products or a
 * currency mismatch.
 */
export function computeCartTotal(
  storeId: string,
  currency: string,
  lines: readonly CartLineInput[],
): CartTotal {
  if (lines.length === 0) {
    throw new AppError('VALIDATION_FAILED', 'cart is empty');
  }
  if (lines.length > MAX_CART_LINES) {
    throw new AppError('VALIDATION_FAILED', `cart may contain at most ${MAX_CART_LINES} lines`);
  }
  const cartCurrency = currency.toUpperCase();
  const seen = new Set<string>();
  const totals: CartLineTotal[] = [];

  for (const line of lines) {
    if (line.storeId !== storeId) {
      throw new AppError('TENANT_SCOPE_VIOLATION', 'cart lines must belong to a single store', {
        details: { productId: line.productId },
      });
    }
    if (!line.published) {
      throw new AppError('UNPROCESSABLE', 'product is not published', {
        details: { productId: line.productId },
      });
    }
    if (line.currency.toUpperCase() !== cartCurrency) {
      throw new AppError('UNPROCESSABLE', 'product currency does not match store currency', {
        details: {
          productId: line.productId,
          expected: cartCurrency,
          actual: line.currency.toUpperCase(),
        },
      });
    }
    if (
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > MAX_LINE_QUANTITY
    ) {
      throw new AppError(
        'VALIDATION_FAILED',
        `quantity must be an integer between 1 and ${MAX_LINE_QUANTITY}`,
        {
          details: { productId: line.productId },
        },
      );
    }
    if (seen.has(line.productId)) {
      throw new AppError('VALIDATION_FAILED', 'duplicate product line; merge quantities instead', {
        details: { productId: line.productId },
      });
    }
    seen.add(line.productId);

    let unitPriceMinor: MinorUnits;
    try {
      unitPriceMinor = parseMinorUnits(line.unitPriceMinor);
    } catch (cause) {
      throw new AppError('VALIDATION_FAILED', 'invalid unit price', {
        details: { productId: line.productId },
        cause,
      });
    }
    totals.push({
      productId: line.productId,
      unitPriceMinor,
      quantity: line.quantity,
      lineTotalMinor: multiplyMinor(unitPriceMinor, line.quantity),
    });
  }

  const subtotalMinor = sumMinor(totals.map((t) => t.lineTotalMinor));
  const adjustmentsMinor = 0n;
  return {
    storeId,
    currency: cartCurrency,
    lines: totals,
    subtotalMinor,
    adjustmentsMinor,
    totalMinor: subtotalMinor + adjustmentsMinor,
    itemCount: totals.reduce((count, t) => count + t.quantity, 0),
  };
}
