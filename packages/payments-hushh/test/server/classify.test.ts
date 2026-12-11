import { PAYMENT_STATES } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LATE_GRACE_MS,
  classifyTip,
  isTerminalPaymentState,
  type TipClassification,
} from '../../src/server/classify.js';

const EXP = new Date('2030-01-01T00:00:00.000Z');
const before = new Date(EXP.getTime() - 1);
const boundary = EXP;
const after = new Date(EXP.getTime() + 60_000);
const graceEnd = new Date(EXP.getTime() + DEFAULT_LATE_GRACE_MS);
const EXPECTED = 1_000_000n;
const tip = (amount: bigint, claimed = false) => ({ amount, claimed });

function cls(
  tipValue: { amount: bigint; claimed: boolean } | null,
  now: Date,
  firstObservedAt?: Date,
  lateGraceMs?: number,
): TipClassification {
  return classifyTip({
    tip: tipValue,
    expectedAmount: EXPECTED,
    expiresAt: EXP,
    now,
    firstObservedAt,
    lateGraceMs,
  });
}

describe('classifyTip', () => {
  it('no deposit before expiry -> pending (not final)', () => {
    expect(cls(null, before)).toEqual({
      state: 'pending',
      reason: 'pending',
      final: false,
      late: false,
      claimed: false,
      observedAt: before,
      recheckUntil: undefined,
    });
  });

  it('no deposit at the boundary second or later -> expired, final only after the late-deposit grace', () => {
    expect(cls(null, boundary)).toEqual({
      state: 'expired',
      reason: 'expired',
      final: false,
      late: true,
      claimed: false,
      observedAt: boundary,
      recheckUntil: graceEnd,
    });
    expect(cls(null, after)).toMatchObject({
      state: 'expired',
      final: false,
      recheckUntil: graceEnd,
    });
    expect(cls(null, new Date(graceEnd.getTime() - 1))).toMatchObject({ final: false });
    expect(cls(null, graceEnd)).toMatchObject({
      state: 'expired',
      reason: 'expired',
      final: true,
      recheckUntil: undefined,
    });
    // lateGraceMs: 0 restores "final at the boundary"; negative or NaN is rejected.
    expect(cls(null, boundary, undefined, 0)).toMatchObject({
      final: true,
      recheckUntil: undefined,
    });
    expect(cls(null, boundary, undefined, 5_000)).toMatchObject({
      final: false,
      recheckUntil: new Date(EXP.getTime() + 5_000),
    });
    expect(() => cls(null, boundary, undefined, -1)).toThrow(RangeError);
    expect(() => cls(null, boundary, undefined, Number.NaN)).toThrow(RangeError);
  });

  it('a deposit first seen during the grace window is late (exception), never expired', () => {
    expect(cls(tip(EXPECTED), after)).toMatchObject({
      state: 'exception',
      reason: 'late',
      final: true,
      recheckUntil: undefined,
    });
  });

  it('exact amount before expiry -> settled (final), including 1 ms before the boundary', () => {
    expect(cls(tip(EXPECTED), before)).toEqual({
      state: 'settled',
      reason: 'settled',
      final: true,
      late: false,
      claimed: false,
      observedAt: before,
      recheckUntil: undefined,
    });
    expect(cls(tip(EXPECTED), new Date(0))).toMatchObject({ state: 'settled' });
  });

  it('exact amount observed at the boundary second or later -> exception (late)', () => {
    expect(cls(tip(EXPECTED), boundary)).toEqual({
      state: 'exception',
      reason: 'late',
      final: true,
      late: true,
      claimed: false,
      observedAt: boundary,
      recheckUntil: undefined,
    });
    expect(cls(tip(EXPECTED), after)).toMatchObject({ state: 'exception', reason: 'late' });
  });

  it('firstObservedAt moves the judgement to the first sighting (settled stays settled after expiry)', () => {
    expect(cls(tip(EXPECTED), after, before)).toEqual({
      state: 'settled',
      reason: 'settled',
      final: true,
      late: false,
      claimed: false,
      observedAt: before,
      recheckUntil: undefined,
    });
    // First sighting at/after expiry is still late; partial/excess keep their reason, `late` reflects it.
    expect(cls(tip(EXPECTED), after, boundary)).toMatchObject({ reason: 'late', late: true });
    expect(cls(tip(EXPECTED - 1n), after, before)).toMatchObject({
      reason: 'partial',
      late: false,
    });
    expect(cls(tip(EXPECTED + 1n), after, after)).toMatchObject({ reason: 'excess', late: true });
    // A hint later than `now` cannot be a first sighting: `now` wins.
    expect(cls(tip(EXPECTED), before, after)).toMatchObject({
      reason: 'settled',
      observedAt: before,
    });
    // Without a tip there was nothing to observe: the hint is ignored.
    expect(cls(null, after, before)).toMatchObject({ state: 'expired', observedAt: after });
    expect(() => cls(tip(EXPECTED), after, new Date(NaN))).toThrow(RangeError);
  });

  it('underpayment -> exception (partial), before and after expiry', () => {
    expect(cls(tip(EXPECTED - 1n), before)).toMatchObject({
      state: 'exception',
      reason: 'partial',
      final: true,
      late: false,
    });
    expect(cls(tip(1n), after)).toMatchObject({
      state: 'exception',
      reason: 'partial',
      late: true,
    });
  });

  it('overpayment -> exception (excess), before and after expiry', () => {
    expect(cls(tip(EXPECTED + 1n), before)).toMatchObject({
      state: 'exception',
      reason: 'excess',
      final: true,
      late: false,
    });
    expect(cls(tip(EXPECTED * 2n), after)).toMatchObject({
      state: 'exception',
      reason: 'excess',
      late: true,
    });
  });

  it('a claimed tip keeps its state and reports claimed', () => {
    expect(cls(tip(EXPECTED, true), before)).toMatchObject({ state: 'settled', claimed: true });
    expect(cls(tip(EXPECTED - 1n, true), before)).toMatchObject({
      state: 'exception',
      claimed: true,
    });
  });

  it('is exhaustive over the (present, amount, expired) grid; only pending and in-grace expired are non-final', () => {
    const amounts = [EXPECTED - 1n, EXPECTED, EXPECTED + 1n];
    const seen = new Set<string>();
    for (const now of [before, boundary, graceEnd]) {
      for (const t of [null, ...amounts.map((a) => tip(a))]) {
        const c = cls(t, now);
        seen.add(`${c.state}/${c.reason}`);
        expect(PAYMENT_STATES).toContain(c.state);
        const inGrace = c.reason === 'expired' && now.getTime() < graceEnd.getTime();
        expect(c.final).toBe(c.reason !== 'pending' && !inGrace);
        expect(c.recheckUntil).toEqual(inGrace ? graceEnd : undefined);
        // Every tip-present outcome is final; expired is terminal for the order even while non-final.
        expect(isTerminalPaymentState(c.state)).toBe(c.state !== 'pending');
      }
    }
    expect([...seen].sort()).toEqual([
      'exception/excess',
      'exception/late',
      'exception/partial',
      'expired/expired',
      'pending/pending',
      'settled/settled',
    ]);
  });

  it('rejects invalid dates and non-positive expectations', () => {
    expect(() =>
      classifyTip({ tip: null, expectedAmount: 1n, expiresAt: new Date(NaN), now: before }),
    ).toThrow(RangeError);
    expect(() =>
      classifyTip({ tip: null, expectedAmount: 0n, expiresAt: EXP, now: before }),
    ).toThrow(RangeError);
  });
});
