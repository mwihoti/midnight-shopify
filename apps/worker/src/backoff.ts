/**
 * Exponential backoff with a cap. Used in two places:
 *  - the outbox poller, to schedule the next attempt at *enqueueing* a row after Redis trouble;
 *  - the BullMQ job options, so a *processor* failure (M4) is retried on the same curve.
 *
 * Pure and deterministic; jitter is opt-in with an injectable random source so tests stay exact.
 */

export interface BackoffPolicy {
  /** Delay before the first retry, in milliseconds. */
  readonly baseMs: number;
  /** Multiplier applied per attempt. */
  readonly factor: number;
  /** Upper bound for any single delay. */
  readonly maxMs: number;
  /** Total attempts including the first; after this the item is parked for an operator. */
  readonly maxAttempts: number;
  /** 0..1 fraction of the delay to randomise (+/-). 0 disables jitter. */
  readonly jitterRatio: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = {
  baseMs: 5_000,
  factor: 2,
  maxMs: 10 * 60_000,
  maxAttempts: 8,
  jitterRatio: 0,
};

export function assertBackoffPolicy(policy: BackoffPolicy): void {
  if (!(policy.baseMs > 0) || !Number.isFinite(policy.baseMs)) {
    throw new RangeError('baseMs must be a positive finite number');
  }
  if (!(policy.factor >= 1) || !Number.isFinite(policy.factor)) {
    throw new RangeError('factor must be >= 1');
  }
  if (!(policy.maxMs >= policy.baseMs)) {
    throw new RangeError('maxMs must be >= baseMs');
  }
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1) {
    throw new RangeError('maxAttempts must be a positive integer');
  }
  if (!(policy.jitterRatio >= 0 && policy.jitterRatio <= 1)) {
    throw new RangeError('jitterRatio must be within [0, 1]');
  }
}

/**
 * Delay (ms) to wait after `failedAttempts` failures (1 = after the first failure).
 * `random` must return a number in [0, 1); only consulted when jitter is enabled.
 */
export function computeBackoffMs(
  failedAttempts: number,
  policy: BackoffPolicy = DEFAULT_BACKOFF,
  random: () => number = Math.random,
): number {
  assertBackoffPolicy(policy);
  if (!Number.isInteger(failedAttempts) || failedAttempts < 1) {
    throw new RangeError('failedAttempts must be an integer >= 1');
  }
  const raw = policy.baseMs * policy.factor ** (failedAttempts - 1);
  const capped = Math.min(policy.maxMs, raw);
  if (policy.jitterRatio === 0) {
    return Math.round(capped);
  }
  const spread = capped * policy.jitterRatio;
  const jittered = capped - spread + random() * 2 * spread;
  return Math.round(Math.min(policy.maxMs, Math.max(0, jittered)));
}

/** True when another retry is allowed after `failedAttempts` failures. */
export function canRetry(failedAttempts: number, policy: BackoffPolicy = DEFAULT_BACKOFF): boolean {
  return failedAttempts < policy.maxAttempts;
}

/** The full (jitter-free) schedule, one entry per retry; handy for docs and tests. */
export function backoffSchedule(policy: BackoffPolicy = DEFAULT_BACKOFF): number[] {
  assertBackoffPolicy(policy);
  const schedule: number[] = [];
  for (let attempt = 1; attempt < policy.maxAttempts; attempt += 1) {
    schedule.push(computeBackoffMs(attempt, { ...policy, jitterRatio: 0 }));
  }
  return schedule;
}

/** BullMQ `JobsOptions` fragment that applies the same curve to processor retries (M4). */
export function toBullmqJobOptions(policy: BackoffPolicy = DEFAULT_BACKOFF): {
  attempts: number;
  backoff: { type: 'exponential'; delay: number };
} {
  assertBackoffPolicy(policy);
  // BullMQ's built-in exponential strategy is delay * 2^(attempt-1) with no cap; the cap is
  // enforced by `maxAttempts` keeping the tail short. A custom capped strategy lands with the
  // processors in M4.
  return { attempts: policy.maxAttempts, backoff: { type: 'exponential', delay: policy.baseMs } };
}
