// Pure classification of an observed vault tip against an invoice's expectation.
//
// SETTLEMENT POLICY (HUSHH_SETTLEMENT_POLICY, assumption to confirm against Midnight finality docs):
// a tip that is present in the indexed vault state counts as final. The indexer only serves state from
// blocks it has ingested; Midnight's consensus does not re-order finalized blocks in normal operation, but
// the exact finality guarantee of the indexer's "latest state" has not been checked against the Midnight
// docs yet. Until then this adapter reports `final: true` as soon as the tip is observed; a conservative
// operator can add a confirmation delay in the worker (M4).
//
// TIMING POLICY: the chain state carries no deposit timestamp (the indexer's "latest state" read has no
// per-entry block time), so lateness is judged at FIRST-OBSERVATION time:
//   - `now` is the time of this read; a tip first seen at or after `expiresAt` is `late` even if it landed
//     a moment before expiry. The residual window is the gap between the last pre-expiry poll and expiry:
//     the InvoiceWatcher therefore schedules a final look `finalLookMs` (default 1 s) before expiry
//     instead of letting its 30 s backoff straddle the boundary, so only a deposit indexed in that last
//     second (plus indexer lag) can be misjudged. That residual is documented, not hidden.
//   - `firstObservedAt`: a caller that persisted when it FIRST saw the tip (the `fetchedAt` of that poll,
//     stored on the payment attempt) passes it back on later reads; classification then uses that
//     instant, so a settled-on-time invoice re-read after expiry (reconciliation, dashboards) stays
//     `settled` instead of flipping to `exception/late`. Without it the stateless read can only use `now`,
//     and the caller's transition guard (PAYMENT_TRANSITIONS.settled = []) is what stops the regression.
//   - LATE-DEPOSIT GRACE (`lateGraceMs`, default DEFAULT_LATE_GRACE_MS): a buyer whose wallet is still
//     proving or submitting at `expiresAt` (proofs take 18-20 s on localnet, plus indexer lag) lands the
//     deposit under a commitment the store has already seen expire. An absent tip at/after expiry is
//     therefore `expired` but NOT final until `expiresAt + lateGraceMs`; the watcher keeps polling through
//     that window so the late deposit is observed and becomes `exception/late` (plan §6) instead of being
//     missed. After the window, `expired` is final: a deposit landing even later is still claimable by
//     the merchant, but only a reconciliation pass over expired attempts (M3/M4, RUNBOOK §11.7) sees it.
import type { PaymentState } from '@veilcommerce/shared';

/**
 * How long after `expiresAt` an absent tip stays non-final (ms). Covers proof + submission + indexing
 * time of a deposit started just before expiry. 120 s is deliberately generous for localnet numbers;
 * revisit against preprod block/indexer timings (HUSHH_SETTLEMENT_POLICY).
 */
export const DEFAULT_LATE_GRACE_MS = 120_000;

export interface ObservedTip {
  readonly amount: bigint;
  readonly claimed: boolean;
}

export type TipClassificationReason =
  'pending' | 'expired' | 'settled' | 'partial' | 'excess' | 'late';

export interface TipClassification {
  readonly state: PaymentState;
  readonly reason: TipClassificationReason;
  /** True when no later poll can change the outcome. `expired` is final only after the late-deposit grace. */
  readonly final: boolean;
  /**
   * For a non-final `expired`: the instant after which it becomes final (`expiresAt + lateGraceMs`);
   * a watcher should poll at least once at or after it. Undefined for every other outcome.
   */
  readonly recheckUntil: Date | undefined;
  /** True when the tip was (first) observed at or after `expiresAt`; set for `late`, `partial` and `excess` too. */
  readonly late: boolean;
  /** Whether the merchant has already claimed the tip (informational; does not affect `state`). */
  readonly claimed: boolean;
  /** The instant lateness was judged at: `firstObservedAt` when given (and earlier than `now`), else `now`. */
  readonly observedAt: Date;
}

export interface ClassifyTipInput {
  /** The vault's `tips.lookup(commitment)` when present, else null. */
  readonly tip: ObservedTip | null;
  readonly expectedAmount: bigint;
  readonly expiresAt: Date;
  /** Time of this read. */
  readonly now: Date;
  /**
   * When the caller already saw this tip in an earlier read, the `fetchedAt` of that read. Lateness is
   * then judged at that earlier instant (never later than `now`). Ignored when `tip` is null.
   */
  readonly firstObservedAt?: Date | undefined;
  /** Late-deposit grace after `expiresAt` during which an absent tip is `expired` but not final. Default DEFAULT_LATE_GRACE_MS; 0 disables. */
  readonly lateGraceMs?: number | undefined;
}

/**
 * Decision table (`expired` means observedAt >= expiresAt, where observedAt is `firstObservedAt` if given
 * and earlier than `now`, else `now`; the offer is payable only while observedAt < expiresAt):
 *
 * | tip     | amount vs expected | expired                         | state     | reason  | final |
 * | ------- | ------------------ | ------------------------------- | --------- | ------- | ----- |
 * | absent  | -                  | no                              | pending   | pending | no    |
 * | absent  | -                  | yes, now < expiresAt + grace    | expired   | expired | no    |
 * | absent  | -                  | yes, now >= expiresAt + grace   | expired   | expired | yes   |
 * | present | ==                 | no                              | settled   | settled | yes   |
 * | present | ==                 | yes                             | exception | late    | yes   |
 * | present | <                  | any                             | exception | partial | yes   |
 * | present | >                  | any                             | exception | excess  | yes   |
 *
 * Amount mismatches dominate lateness (the `late` flag still reports it): the commitment is burnt either
 * way and the merchant can still claim whatever landed, so the operator needs the amount problem first.
 */
export function classifyTip(input: ClassifyTipInput): TipClassification {
  const nowMs = input.now.getTime();
  const expMs = input.expiresAt.getTime();
  if (!Number.isFinite(nowMs) || !Number.isFinite(expMs)) {
    throw new RangeError('classifyTip: invalid date');
  }
  if (input.expectedAmount <= 0n) {
    throw new RangeError('classifyTip: expectedAmount must be positive');
  }
  const grace = input.lateGraceMs ?? DEFAULT_LATE_GRACE_MS;
  if (!Number.isFinite(grace) || grace < 0) {
    throw new RangeError('classifyTip: lateGraceMs must be a finite number >= 0');
  }
  if (input.tip === null) {
    const observedAt = input.now;
    const late = nowMs >= expMs;
    if (!late) {
      return {
        state: 'pending',
        reason: 'pending',
        final: false,
        late,
        claimed: false,
        observedAt,
        recheckUntil: undefined,
      };
    }
    const graceEndMs = expMs + grace;
    const final = nowMs >= graceEndMs;
    return {
      state: 'expired',
      reason: 'expired',
      final,
      late,
      claimed: false,
      observedAt,
      recheckUntil: final ? undefined : new Date(graceEndMs),
    };
  }
  let observedAt = input.now;
  if (input.firstObservedAt !== undefined) {
    const firstMs = input.firstObservedAt.getTime();
    if (!Number.isFinite(firstMs)) throw new RangeError('classifyTip: invalid firstObservedAt');
    if (firstMs < nowMs) observedAt = input.firstObservedAt;
  }
  const late = observedAt.getTime() >= expMs;
  const { amount, claimed } = input.tip;
  const base = { final: true, late, claimed, observedAt, recheckUntil: undefined } as const;
  if (amount < input.expectedAmount) {
    return { state: 'exception', reason: 'partial', ...base };
  }
  if (amount > input.expectedAmount) {
    return { state: 'exception', reason: 'excess', ...base };
  }
  return late
    ? { state: 'exception', reason: 'late', ...base }
    : { state: 'settled', reason: 'settled', ...base };
}

/**
 * Payment states that no later chain read can change. `expired` is included because the stored state is
 * terminal for the order's lifecycle; whether a watcher may still poll it is decided by `final` (the
 * late-deposit grace), see `InvoiceWatcher`.
 */
export function isTerminalPaymentState(state: PaymentState): boolean {
  return state === 'settled' || state === 'expired' || state === 'exception' || state === 'failed';
}
