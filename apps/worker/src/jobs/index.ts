/**
 * Job registry: maps every job type to its queue and payload schema, and validates an outbox
 * record's payload before it is enqueued. Processors (M4) consume the same schemas so a payload
 * accepted here is guaranteed to parse on the other side.
 */
import { z } from 'zod';

import { QUEUE_NAMES, type QueueName } from '../queues.js';
import {
  CREDENTIAL_JOB_TYPES,
  credentialJobSchema,
  type CredentialJob,
} from './credential-issuance.js';
import { DELIVERY_JOB_TYPES, deliveryJobSchema, type DeliveryJob } from './delivery.js';
import {
  RECONCILIATION_JOB_TYPES,
  reconciliationJobSchema,
  type ReconciliationJob,
} from './reconciliation.js';

export * from './credential-issuance.js';
export * from './delivery.js';
export * from './reconciliation.js';

export const JOB_TYPES = [
  ...DELIVERY_JOB_TYPES,
  ...CREDENTIAL_JOB_TYPES,
  ...RECONCILIATION_JOB_TYPES,
] as const;
export type JobType = (typeof JOB_TYPES)[number];

export const jobTypeSchema = z.enum(JOB_TYPES);

export type JobPayload = DeliveryJob | CredentialJob | ReconciliationJob;

/** Any job payload: `type` discriminates; the queue is derived from it. */
export const jobPayloadSchema = z.discriminatedUnion('type', [
  ...deliveryJobSchema.options,
  ...credentialJobSchema.options,
  ...reconciliationJobSchema.options,
]);

const QUEUE_FOR_TYPE: Readonly<Record<JobType, QueueName>> = {
  send_order_email: QUEUE_NAMES.delivery,
  deliver_order: QUEUE_NAMES.delivery,
  issue_credential: QUEUE_NAMES.credentialIssuance,
  revoke_credential: QUEUE_NAMES.credentialIssuance,
  reconcile_payment: QUEUE_NAMES.reconciliation,
  reconcile_credential: QUEUE_NAMES.reconciliation,
};

export function queueForJobType(type: JobType): QueueName {
  return QUEUE_FOR_TYPE[type];
}

export function isJobType(value: unknown): value is JobType {
  return jobTypeSchema.safeParse(value).success;
}

/**
 * Validate an unknown payload. Returns the parsed job or a human-readable reason; never throws so
 * the poller can mark the outbox row as poisoned instead of crashing the loop.
 */
export function parseJobPayload(
  payload: unknown,
): { ok: true; job: JobPayload } | { ok: false; reason: string } {
  const result = jobPayloadSchema.safeParse(payload);
  if (result.success) {
    return { ok: true, job: result.data };
  }
  const reason = result.error.issues
    .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
  return { ok: false, reason };
}
