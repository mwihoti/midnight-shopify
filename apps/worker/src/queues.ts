/**
 * Queue names and the queue port the outbox poller enqueues into (plan section 2: transactional
 * outbox -> background worker; section 6 step 5: deterministic dedupe keys).
 *
 * Three queues keep unrelated failure domains apart: a proof-server outage must not block order
 * emails, and reconciliation must not be starved by a burst of deliveries.
 */

export const QUEUE_NAMES = {
  /** Order e-mails, magic links, download authorisation prep. */
  delivery: 'delivery',
  /** Hand-off to apps/privacy-issuer for Midnight credential issue/revoke (M5). */
  credentialIssuance: 'credential-issuance',
  /** Missed-webhook and stuck-payment sweeps (plan section 6 step 8). */
  reconciliation: 'reconciliation',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export const ALL_QUEUE_NAMES: readonly QueueName[] = Object.values(QUEUE_NAMES);

export function isQueueName(value: unknown): value is QueueName {
  return typeof value === 'string' && (ALL_QUEUE_NAMES as readonly string[]).includes(value);
}

/** Options the poller passes for every enqueue; mirrors the BullMQ `JobsOptions` subset we rely on. */
export interface EnqueueOptions {
  /** Deterministic id derived from the dedupe key; the queue must treat it as unique. */
  readonly jobId: string;
  readonly attempts: number;
  readonly backoff: { readonly type: 'exponential'; readonly delay: number };
}

export interface EnqueueResult {
  readonly jobId: string;
  /** True when a job with the same id already existed and no new work was created. */
  readonly duplicate: boolean;
}

/**
 * Minimal queue port. The production implementation wraps a BullMQ `Queue`
 * (`./outbox/bullmq-queue.ts`); unit tests use `InMemoryQueue` (`./outbox/in-memory-queue.ts`).
 */
export interface QueuePort {
  readonly name: QueueName;
  add(jobName: string, data: unknown, options: EnqueueOptions): Promise<EnqueueResult>;
  close(): Promise<void>;
}

export type QueueRegistry = Readonly<Record<QueueName, QueuePort>>;
