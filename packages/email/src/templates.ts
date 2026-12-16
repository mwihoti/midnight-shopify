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
  );
  const text = [
    `Thank you for your order (${input.orderId}).`,
    '',
    'Items:',
    ...lines,
    '',
    `Total: ${formatMinor(input.totalMinor, input.currency)}`,
    '',
    'You will receive a separate e-mail with your download links once payment is confirmed.',
  ].join('\n');
  return { subject: `Order confirmation - ${input.orderId}`, text };
}

export interface MagicLinkItem {
  readonly fileName: string;
  readonly url: string;
}

export interface MagicLinkEmailInput {
  readonly orderId: string;
  readonly links: readonly MagicLinkItem[];
}

export function magicLinkEmail(input: MagicLinkEmailInput): { subject: string; text: string } {
  const lines = input.links.map((link) => `  - ${link.fileName}: ${link.url}`);
  const text = [
    `Your order (${input.orderId}) is ready to download.`,
    '',
    ...lines,
    '',
    'Each link is personal to this purchase, expires after a while and can be used a limited',
    'number of times - do not share it.',
  ].join('\n');
  return { subject: `Your download links - order ${input.orderId}`, text };
}
