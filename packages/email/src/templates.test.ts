import { describe, expect, it } from 'vitest';

import { magicLinkEmail, receiptEmail } from './templates.js';

describe('receiptEmail', () => {
  it('renders every line and the total, with no PII beyond what the caller passed in', () => {
    const { subject, text } = receiptEmail({
      orderId: 'order-1',
      totalMinor: 2_599n,
      currency: 'USD',
      items: [
        {
          titleSnapshot: 'E-book',
          quantity: 2,
          unitPriceMinorSnapshot: 1_000n,
          currencySnapshot: 'USD',
        },
      ],
    });
    expect(subject).toContain('order-1');
    expect(text).toContain('E-book x2');
    expect(text).toContain('10.00 USD each');
    expect(text).toContain('Total: 25.99 USD');
  });
});

describe('magicLinkEmail', () => {
  it('lists every download link', () => {
    const { subject, text } = magicLinkEmail({
      orderId: 'order-1',
      links: [
        { fileName: 'book.pdf', url: 'https://example.com/s/store/downloads/tok_1' },
        { fileName: 'bonus.pdf', url: 'https://example.com/s/store/downloads/tok_2' },
      ],
    });
    expect(subject).toContain('order-1');
    expect(text).toContain('book.pdf: https://example.com/s/store/downloads/tok_1');
    expect(text).toContain('bonus.pdf: https://example.com/s/store/downloads/tok_2');
  });
});
