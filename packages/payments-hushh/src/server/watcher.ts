// Polling settlement discovery. Hushh has no webhooks: the worker (M3/M4) polls `adapter.getInvoice`
// with exponential backoff until the state is terminal (settled / expired / exception / failed) or a
// deadline passes. Pure: injectable sleep and clock, no database, no timers of its own in tests.
//
// A buyer's "I paid, tx X" hint may call `poke()` to trigger an immediate poll. It never sets state: only
// what the chain reports through getInvoice does.
//
// EXPIRY: lateness is judged at observation time (classify.ts TIMING POLICY), so a backoff interval that
// straddles `expiresAt` would turn an on-time deposit into `exception/late`. The watcher therefore clamps
// the backoff near expiry: one final look `finalLookMs` before `expiresAt`, then one poll at expiry. The
// residual misjudgement window is `finalLookMs` plus indexer lag.
//
// LATE-DEPOSIT GRACE: at expiry an absent tip reads `expired` with `final: false` (classify.ts). The
// watcher does NOT stop on a non-final `expired`; it keeps polling (backoff clamped so the last poll
// lands at `expiresAt + lateGraceMs`) until the status is final, so a deposit that was still proving at
// expiry is observed and reported as `exception/late` rather than silently left behind.
import type { InvoiceStatus, PaymentAdapter } from '@veilcommerce/payments';
import { AppError, isAppError } from '@veilcommerce/shared';

import { DEFAULT_LATE_GRACE_MS, isTerminalPaymentState } from './classify.js';

export interface WatchInvoiceOptions {
  readonly adapter: Pick<PaymentAdapter, 'getInvoice'>;
  readonly accountRef: string;
  readonly invoiceId: string;
  /** First poll delay (ms); doubles each poll up to `maxIntervalMs`. Default 2000. */
  readonly intervalMs?: number | undefined;
  /** Default 30000. */
  readonly maxIntervalMs?: number | undefined;
  /**
   * How long before the invoice's `expiresAt` the final pre-expiry poll happens (ms). Default 1000. The
   * backoff never skips over expiry: the last two polls are at `expiresAt - finalLookMs` and `expiresAt`.
   */
  readonly finalLookMs?: number | undefined;
  /**
   * Late-deposit grace after `expiresAt` (ms). Must equal the adapter's `lateGraceMs` (both default to
   * DEFAULT_LATE_GRACE_MS). The backoff is clamped so one poll lands exactly at `expiresAt + lateGraceMs`,
   * where `expired` becomes final.
   */
  readonly lateGraceMs?: number | undefined;
  /**
   * Stop polling at this time even if still non-terminal (result.timedOut = true). Default: no deadline.
   * In practice getInvoice reports a final `expired` once the invoice expires plus the grace, so the loop
   * ends by itself.
   */
  readonly deadline?: Date | undefined;
  readonly onUpdate?: ((status: InvoiceStatus) => void) | undefined;
  /** Called for transient errors that will be retried (default: UPSTREAM_UNAVAILABLE). */
  readonly onError?: ((error: unknown, attempt: number) => void) | undefined;
  readonly isTransient?: ((error: unknown) => boolean) | undefined;
  /** Give up after this many consecutive transient errors (default 10). */
  readonly maxConsecutiveErrors?: number | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface WatchInvoiceResult {
  /** Last status observed (terminal unless `timedOut`). */
  readonly status: InvoiceStatus;
  readonly polls: number;
  readonly timedOut: boolean;
}

export interface InvoiceWatcher {
  readonly done: Promise<WatchInvoiceResult>;
  /** Poll now instead of waiting for the next backoff tick (e.g. buyer reported a tx id). */
  poke(): void;
  /** Stop after the current poll; `done` resolves with timedOut = true if still non-terminal. */
  stop(): void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const defaultIsTransient = (error: unknown) =>
  isAppError(error) && error.code === 'UPSTREAM_UNAVAILABLE';

export function createInvoiceWatcher(opts: WatchInvoiceOptions): InvoiceWatcher {
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? (() => new Date());
  const isTransient = opts.isTransient ?? defaultIsTransient;
  const maxErrors = opts.maxConsecutiveErrors ?? 10;
  const baseInterval = opts.intervalMs ?? 2_000;
  const maxInterval = opts.maxIntervalMs ?? 30_000;
  const finalLook = opts.finalLookMs ?? 1_000;
  const lateGrace = opts.lateGraceMs ?? DEFAULT_LATE_GRACE_MS;
  if (
    baseInterval <= 0 ||
    maxInterval < baseInterval ||
    finalLook <= 0 ||
    !Number.isFinite(lateGrace) ||
    lateGrace < 0
  ) {
    throw new AppError(
      'VALIDATION_FAILED',
      'watcher intervals must satisfy 0 < intervalMs <= maxIntervalMs, finalLookMs > 0 and lateGraceMs >= 0',
    );
  }

  /**
   * Sleep for the backoff `interval`, unless that would cross the invoice's expiry: then sleep to the
   * final look (`expiresAt - finalLook`) or, once past it, exactly to `expiresAt`. After expiry (the
   * late-deposit grace), never sleep past `expiresAt + lateGrace`, where `expired` becomes final.
   * Returns `interval` when the expiry is unknown or far away.
   */
  const clampToExpiry = (interval: number, last: InvoiceStatus | undefined): number => {
    if (last === undefined) return interval;
    const remaining = last.expiresAt.getTime() - now().getTime();
    if (!Number.isFinite(remaining)) return interval;
    if (remaining <= 0) {
      const graceRemaining = remaining + lateGrace;
      return graceRemaining > 0 ? Math.min(interval, graceRemaining) : interval;
    }
    if (remaining <= finalLook) return remaining;
    if (remaining - finalLook < interval) return remaining - finalLook;
    return interval;
  };

  /**
   * Polling stops on a final status, or on a terminal state other than `expired` (adapters that never
   * set `final`). A non-final `expired` is the late-deposit grace window and keeps polling.
   */
  const shouldStop = (status: InvoiceStatus): boolean =>
    status.final || (isTerminalPaymentState(status.state) && status.state !== 'expired');

  let stopped = false;
  let wake: (() => void) | null = null;
  const poke = () => {
    wake?.();
  };
  const stop = () => {
    stopped = true;
    wake?.();
  };

  const waitFor = (ms: number) =>
    new Promise<void>((resolve) => {
      wake = resolve;
      void sleep(ms).then(resolve, resolve);
    }).finally(() => {
      wake = null;
    });

  const done = (async (): Promise<WatchInvoiceResult> => {
    let interval = baseInterval;
    let polls = 0;
    let consecutiveErrors = 0;
    let last: InvoiceStatus | undefined;
    for (;;) {
      try {
        last = await opts.adapter.getInvoice(opts.accountRef, opts.invoiceId);
        polls += 1;
        consecutiveErrors = 0;
        opts.onUpdate?.(last);
        if (shouldStop(last)) {
          return { status: last, polls, timedOut: false };
        }
      } catch (error) {
        if (!isTransient(error)) throw error;
        consecutiveErrors += 1;
        opts.onError?.(error, consecutiveErrors);
        if (consecutiveErrors >= maxErrors) throw error;
      }
      if (stopped || (opts.deadline !== undefined && now().getTime() >= opts.deadline.getTime())) {
        if (last === undefined) {
          throw new AppError(
            'UPSTREAM_UNAVAILABLE',
            'invoice watcher ended before any poll succeeded',
          );
        }
        return { status: last, polls, timedOut: true };
      }
      await waitFor(clampToExpiry(interval, last));
      interval = Math.min(interval * 2, maxInterval);
      if (stopped && last !== undefined) return { status: last, polls, timedOut: true };
    }
  })();

  return { done, poke, stop };
}

/** Convenience: run a watcher to completion. */
export function watchInvoice(opts: WatchInvoiceOptions): Promise<WatchInvoiceResult> {
  return createInvoiceWatcher(opts).done;
}
