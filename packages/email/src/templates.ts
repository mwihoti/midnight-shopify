/**
 * Pure e-mail template functions (M4 design, docs/M4_DESIGN.md §7). Plain text only - buyers and
 * merchants on constrained mail clients must be able to read these; `html` is left unset rather
 * than adding a second rendering path no test could usefully diff.
 *
 * Every input here is already server-resolved (an order snapshot, a list of download URLs); none
 * of these functions touches the database or the network.
 */

export interface ReceiptLine {
  readonly titleSnapshot: string;
  readonly quantity: number;
  readonly unitPriceMinorSnapshot: bigint;
  readonly currencySnapshot: string;
}

export interface ReceiptEmailInput {
  readonly orderId: string;
  readonly totalMinor: bigint;
  readonly currency: string;
  readonly items: readonly ReceiptLine[];
}

function formatMinor(amountMinor: bigint, currency: string): string {
  // Every store currency in the MVP is a 2-decimal ISO-4217 unit (plan §11); a float-free formatter
  // for an arbitrary-decimals currency is commerce-package scope, not this template's concern.
  const sign = amountMinor < 0n ? '-' : '';
  const abs = amountMinor < 0n ? -amountMinor : amountMinor;
  const whole = abs / 100n;
  const cents = (abs % 100n).toString().padStart(2, '0');
  return `${sign}${whole}.${cents} ${currency}`;
}

export function receiptEmail(input: ReceiptEmailInput): { subject: string; text: string } {
  const lines = input.items.map(
    (item) =>
      `  - ${item.titleSnapshot} x${item.quantity} (${formatMinor(item.unitPriceMinorSnapshot, item.currencySnapshot)} each)`,
