import { describe, expect, it } from 'vitest';

import { buildJobId, composeDedupeKey, DEDUPE_KEY_MAX_LENGTH } from './dedupe.js';

describe('dedupe-key -> job id mapping', () => {
  it('is deterministic and BullMQ-safe', () => {
    const key = composeDedupeKey('payment-settled', 'pa_123', 'evt:with:colons');
    const id = buildJobId('deliver_order', key);
    expect(buildJobId('deliver_order', key)).toBe(id);
    expect(id).toMatch(/^deliver_order__[0-9a-f]{32}$/);
    expect(id).not.toContain(':');
    expect(/^\d+$/.test(id)).toBe(false);
  });

  it('separates job types sharing one dedupe key', () => {
    expect(buildJobId('send_order_email', 'k')).not.toBe(buildJobId('deliver_order', 'k'));
  });

  it('separates distinct keys', () => {
    expect(buildJobId('deliver_order', 'a/b')).not.toBe(buildJobId('deliver_order', 'a/c'));
  });

  it('rejects empty, padded or oversized keys', () => {
    expect(() => buildJobId('deliver_order', '')).toThrow(RangeError);
    expect(() => buildJobId('deliver_order', ' x')).toThrow(RangeError);
    expect(() => buildJobId('deliver_order', 'x'.repeat(DEDUPE_KEY_MAX_LENGTH + 1))).toThrow(
      RangeError,
    );
  });

  it('composes keys without ambiguity', () => {
    expect(composeDedupeKey('a', 'b')).toBe('a/b');
    expect(() => composeDedupeKey('a', '')).toThrow(RangeError);
    expect(() => composeDedupeKey('a/b', 'c')).toThrow(RangeError);
    expect(() => composeDedupeKey()).toThrow(RangeError);
  });
});
