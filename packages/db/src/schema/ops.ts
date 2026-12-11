/**
 * Operational tables (plan section 4): outbox_jobs (transactional outbox consumed by the worker)
 * and audit_events (operator audit trail with redacted metadata).
 *
 * `store_id` is nullable on both: platform-level jobs/events have none and are therefore
 * invisible to the RLS-scoped app role (only the service role sees them).
 */
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';

import { createdAt, timestamptz, updatedAt, uuidPrimaryKey } from './columns.js';
import { auditActorTypeEnum, outboxStatusEnum } from './enums.js';
import { organizations } from './identity.js';
import { stores } from './stores.js';

export const outboxJobs = pgTable(
  'outbox_jobs',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id').references(() => stores.id, { onDelete: 'cascade' }),
    /** Domain event that produced this job (e.g. the payment attempt / webhook event id). */
    eventId: uuid('event_id').notNull(),
    /** Job type handled by the worker, e.g. deliver_order_email, issue_credential. */
    type: text('type').notNull(),
    /** Deterministic key (type + subject) so retries and duplicate webhooks collapse to one job. */
    dedupeKey: text('dedupe_key').notNull(),
    /** Job arguments. Must not contain secrets or raw provider payloads. */
    payload: jsonb('payload')
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: outboxStatusEnum('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(10),
    nextAttemptAt: timestamptz('next_attempt_at').notNull().defaultNow(),
    lockedAt: timestamptz('locked_at'),
    lockedBy: text('locked_by'),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    completedAt: timestamptz('completed_at'),
  },
  (t) => [
    unique('outbox_jobs_dedupe_key_unique').on(t.dedupeKey),
    index('outbox_jobs_status_next_attempt_at_idx').on(t.status, t.nextAttemptAt),
    index('outbox_jobs_store_id_idx').on(t.storeId),
    index('outbox_jobs_event_id_idx').on(t.eventId),
    check('outbox_jobs_attempts_nonnegative_check', sql`${t.attempts} >= 0`),
    check('outbox_jobs_max_attempts_positive_check', sql`${t.maxAttempts} > 0`),
  ],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuidPrimaryKey(),
    storeId: uuid('store_id').references(() => stores.id, { onDelete: 'set null' }),
    orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'set null' }),
    actorType: auditActorTypeEnum('actor_type').notNull(),
    /** users.id for user actors; null for system/service actors. Not a FK so audit survives deletes. */
    actorId: uuid('actor_id'),
    /** Dotted verb such as product.publish, order.refund_confirm, credential.revoke. */
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    /** REDACTED metadata only - never e-mails, tokens, secrets or raw payloads (plan section 9). */
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Keyed hash of the client IP, if recorded at all. */
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_events_store_id_created_at_idx').on(t.storeId, t.createdAt),
    index('audit_events_org_id_created_at_idx').on(t.orgId, t.createdAt),
    index('audit_events_actor_id_idx').on(t.actorId),
    index('audit_events_resource_idx').on(t.resourceType, t.resourceId),
  ],
);
