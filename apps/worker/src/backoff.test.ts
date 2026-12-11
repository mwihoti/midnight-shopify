import { describe, expect, it } from 'vitest';

import {
  backoffSchedule,
  canRetry,
  computeBackoffMs,
  DEFAULT_BACKOFF,
  toBullmqJobOptions,
} from './backoff.js';

describe('backoff', () => {
  it('doubles from the base and caps at maxMs', () => {
    expect(backoffSchedule(DEFAULT_BACKOFF)).toEqual([
      5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000,
    ]);
    // attempt 8 would be 640s but the cap is 600s; also no retry remains after maxAttempts.
    expect(computeBackoffMs(8)).toBe(600_000);
    expect(computeBackoffMs(50)).toBe(600_000);
  });

  it('is deterministic without jitter and bounded with jitter', () => {
    expect(computeBackoffMs(3)).toBe(computeBackoffMs(3));
    const policy = { ...DEFAULT_BACKOFF, jitterRatio: 0.5 };
    expect(computeBackoffMs(2, policy, () => 0)).toBe(5_000); // 10s - 50%
    expect(computeBackoffMs(2, policy, () => 0.5)).toBe(10_000);
    expect(computeBackoffMs(2, policy, () => 0.999)).toBeLessThanOrEqual(15_000);
    expect(computeBackoffMs(8, policy, () => 0.999)).toBeLessThanOrEqual(policy.maxMs);
  });

  it('stops retrying once maxAttempts is reached', () => {
    expect(canRetry(1)).toBe(true);
    expect(canRetry(DEFAULT_BACKOFF.maxAttempts - 1)).toBe(true);
    expect(canRetry(DEFAULT_BACKOFF.maxAttempts)).toBe(false);
  });

  it('rejects nonsensical policies and attempts', () => {
    expect(() => computeBackoffMs(0)).toThrow(RangeError);
    expect(() => computeBackoffMs(1, { ...DEFAULT_BACKOFF, factor: 0.5 })).toThrow(RangeError);
    expect(() => computeBackoffMs(1, { ...DEFAULT_BACKOFF, maxMs: 1 })).toThrow(RangeError);
    expect(() => computeBackoffMs(1, { ...DEFAULT_BACKOFF, jitterRatio: 2 })).toThrow(RangeError);
  });

  it('exports BullMQ-compatible options on the same curve', () => {
    expect(toBullmqJobOptions()).toEqual({
      attempts: 8,
      backoff: { type: 'exponential', delay: 5_000 },
    });
  });
});
