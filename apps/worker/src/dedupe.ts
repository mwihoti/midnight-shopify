/**
 * Deterministic dedupe-key -> BullMQ job id mapping (plan section 6 step 5: "Worker retries with
 * deterministic dedupe keys. Duplicate webhooks must not create extra entitlements, emails or
 * charges").
 *
 * Two layers of dedupe:
 *  1. Database (M4): the outbox table has a UNIQUE(dedupe_key) constraint, so the webhook handler
 *     cannot even insert a second row for the same logical event.
 *  2. Queue (this file): the outbox row's dedupe key is hashed into the BullMQ `jobId`. BullMQ
 *     treats a custom jobId as unique while the job exists (waiting, delayed, active, completed or
 *     failed within the retention window), so re-polling the same row, or two rows that somehow
 *     share a key, produce one unit of work.
 *
 * Why hash instead of using the key verbatim: BullMQ refuses custom ids that contain ":" or that
 * are pure integers, and keys may embed provider event ids of arbitrary shape and length. A
 * SHA-256 digest is fixed-width, safe, and still deterministic. The raw key stays in the job data
 * for debugging.
 */
import { createHash } from 'node:crypto';

import type { JobType } from './jobs/index.js';

export const DEDUPE_KEY_MAX_LENGTH = 512;

/** Hex digest length kept in the id: 128 bits of collision resistance is ample for a queue. */
const DIGEST_HEX_LENGTH = 32;

export function assertValidDedupeKey(dedupeKey: string): void {
  if (typeof dedupeKey !== 'string' || dedupeKey.trim().length === 0) {
    throw new RangeError('dedupeKey must be a non-empty string');
  }
  if (dedupeKey.length > DEDUPE_KEY_MAX_LENGTH) {
    throw new RangeError(`dedupeKey must be at most ${DEDUPE_KEY_MAX_LENGTH} characters`);
  }
  if (dedupeKey !== dedupeKey.trim()) {
    throw new RangeError('dedupeKey must not have leading or trailing whitespace');
  }
}

/**
 * Build the job id for a (type, dedupeKey) pair. Same inputs always give the same id; different
 * job types with the same key get different ids (an order can legitimately need both an e-mail
 * and a credential job keyed by the same event).
 */
export function buildJobId(type: JobType, dedupeKey: string): string {
  assertValidDedupeKey(dedupeKey);
  const digest = createHash('sha256')
    .update(`${type}\u0000${dedupeKey}`, 'utf8')
    .digest('hex')
    .slice(0, DIGEST_HEX_LENGTH);
  return `${type}__${digest}`;
}

/**
 * Convenience for callers (webhook handler, M4) that build keys: joins parts with "/" after
 * refusing empty segments, so "evt/abc" and "evt//abc" cannot collide by accident.
 */
export function composeDedupeKey(...parts: readonly string[]): string {
  if (parts.length === 0) {
    throw new RangeError('composeDedupeKey needs at least one part');
  }
  for (const part of parts) {
    if (part.length === 0 || part.includes('/')) {
      throw new RangeError('dedupe key parts must be non-empty and must not contain "/"');
    }
  }
  const key = parts.join('/');
  assertValidDedupeKey(key);
  return key;
}
