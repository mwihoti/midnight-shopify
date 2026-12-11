/**
 * IN-MEMORY SIMULATION - not for production.
 *
 * An `OutboxStore` backed by a Map. It exists so the poller can be unit-tested without PostgreSQL
 * and so the M0 process skeleton can boot. It forgets everything on restart, is not safe across
 * processes and does no row locking. The durable Drizzle implementation lands in M4 inside
 * @veilcommerce/db.
 */
import type { FetchDueJobsInput, MarkAttemptInput, OutboxRecord, OutboxStore } from './port.js';

export const IN_MEMORY_OUTBOX_LABEL = 'IN-MEMORY SIMULATION - not for production' as const;

export type InMemoryOutboxStatus = 'pending' | 'enqueued' | 'parked';

export interface InMemoryOutboxRow extends OutboxRecord {
  readonly status: InMemoryOutboxStatus;
  readonly lastError: string | undefined;
  readonly jobId: string | undefined;
  readonly updatedAt: Date;
}

export type NewOutboxRecord = Omit<OutboxRecord, 'attempts' | 'availableAt' | 'createdAt'> &
  Partial<Pick<OutboxRecord, 'attempts' | 'availableAt' | 'createdAt'>>;

export class InMemoryOutboxStore implements OutboxStore {
  readonly label = IN_MEMORY_OUTBOX_LABEL;
  private readonly rows = new Map<string, InMemoryOutboxRow>();

  constructor(private readonly clock: () => Date = () => new Date()) {}

  /**
   * Insert a row. Mirrors the M4 UNIQUE(dedupe_key) constraint: a second insert with the same
   * dedupe key is ignored and `false` is returned.
   */
  insert(record: NewOutboxRecord): boolean {
    for (const existing of this.rows.values()) {
      if (existing.dedupeKey === record.dedupeKey) {
        return false;
      }
    }
    if (this.rows.has(record.id)) {
      throw new Error(`outbox row ${record.id} already exists`);
    }
    const now = this.clock();
    this.rows.set(record.id, {
      ...record,
      attempts: record.attempts ?? 0,
      availableAt: record.availableAt ?? now,
      createdAt: record.createdAt ?? now,
      status: 'pending',
      lastError: undefined,
      jobId: undefined,
      updatedAt: now,
    });
    return true;
  }

  async fetchDueJobs(input: FetchDueJobsInput): Promise<OutboxRecord[]> {
    const due = [...this.rows.values()]
      .filter((row) => row.status === 'pending' && row.availableAt.getTime() <= input.now.getTime())
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, Math.max(0, input.limit));
    return due.map((row) => this.toRecord(row));
  }

  async markAttempt(input: MarkAttemptInput): Promise<void> {
    const row = this.rows.get(input.id);
    if (row === undefined) {
      throw new Error(`outbox row ${input.id} not found`);
    }
    const { outcome } = input;
    switch (outcome.kind) {
      case 'enqueued':
        this.rows.set(input.id, {
          ...row,
          status: 'enqueued',
          jobId: outcome.jobId,
          lastError: undefined,
          updatedAt: input.now,
        });
        return;
      case 'retry':
        this.rows.set(input.id, {
          ...row,
          attempts: row.attempts + 1,
          availableAt: outcome.nextAttemptAt,
          lastError: outcome.error,
          updatedAt: input.now,
        });
        return;
      case 'parked':
        this.rows.set(input.id, {
          ...row,
          status: 'parked',
          attempts: row.attempts + 1,
          lastError: outcome.error,
          updatedAt: input.now,
        });
        return;
    }
  }

  get(id: string): InMemoryOutboxRow | undefined {
    return this.rows.get(id);
  }

  all(): InMemoryOutboxRow[] {
    return [...this.rows.values()];
  }

  size(): number {
    return this.rows.size;
  }

  private toRecord(row: InMemoryOutboxRow): OutboxRecord {
    return {
      id: row.id,
      storeId: row.storeId,
      queue: row.queue,
      type: row.type,
      dedupeKey: row.dedupeKey,
      payload: row.payload,
      attempts: row.attempts,
      availableAt: row.availableAt,
      createdAt: row.createdAt,
    };
  }
}
