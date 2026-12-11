import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_BACKOFF } from '../backoff.js';
import { buildJobId } from '../dedupe.js';
import { ALL_QUEUE_NAMES, QUEUE_NAMES, type QueueName, type QueueRegistry } from '../queues.js';
import { InMemoryQueue } from './in-memory-queue.js';
import { InMemoryOutboxStore } from './in-memory-store.js';
import { OutboxPoller } from './poller.js';
import type { FetchDueJobsInput, MarkAttemptInput, OutboxRecord, OutboxStore } from './port.js';

const STORE_A = '0f6c6c3a-2f7e-4c1a-9f0e-6b4d5a1e2c3d';
const STORE_B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const ORDER = '7a1e9b2c-3d4f-4a5b-8c6d-7e8f9a0b1c2d';
const ENT = '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const CRED = '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a';

let now: Date;
const clock = (): Date => now;

function makeQueues(): Record<QueueName, InMemoryQueue> {
  return Object.fromEntries(
    ALL_QUEUE_NAMES.map((name) => [name, new InMemoryQueue(name, () => now.getTime())]),
  ) as Record<QueueName, InMemoryQueue>;
}

function deliveryRow(id: string, dedupeKey: string, storeId = STORE_A) {
  return {
    id,
    storeId,
    queue: QUEUE_NAMES.delivery,
    type: 'deliver_order',
    dedupeKey,
    payload: { type: 'deliver_order', storeId, orderId: ORDER, entitlementIds: [ENT] },
  };
}

beforeEach(() => {
  now = new Date('2026-12-10T12:00:00.000Z');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('OutboxPoller', () => {
  it('enqueues each due job exactly once with a deterministic id and marks the row', async () => {
    const store = new InMemoryOutboxStore(clock);
    const queues = makeQueues();
    store.insert(deliveryRow('row-1', 'payment-settled/pa_1/evt_1'));
    store.insert({
      id: 'row-2',
      storeId: STORE_A,
      queue: QUEUE_NAMES.credentialIssuance,
      type: 'issue_credential',
      dedupeKey: 'credential/cred_1',
      payload: {
        type: 'issue_credential',
        storeId: STORE_A,
        credentialId: CRED,
        entitlementId: ENT,
      },
    });
    store.insert({
      id: 'row-future',
      storeId: STORE_A,
      queue: QUEUE_NAMES.reconciliation,
      type: 'reconcile_payment',
      dedupeKey: 'reconcile/pa_2',
      payload: {
        type: 'reconcile_payment',
        storeId: STORE_A,
        paymentAttemptId: ORDER,
        reason: 'scheduled_sweep',
      },
      availableAt: new Date(now.getTime() + 60_000),
    });

    const poller = new OutboxPoller({ store, queues: queues as QueueRegistry, clock });
    const summary = await poller.tick();

    expect(summary).toEqual({ fetched: 2, enqueued: 2, duplicates: 0, retried: 0, parked: 0 });
    expect(queues.delivery.size()).toBe(1);
    expect(queues['credential-issuance'].size()).toBe(1);
    expect(queues.reconciliation.size()).toBe(0);

    const job = queues.delivery.list()[0];
    expect(job?.id).toBe(buildJobId('deliver_order', 'payment-settled/pa_1/evt_1'));
    expect(job?.name).toBe('deliver_order');
    expect(job?.data).toMatchObject({ orderId: ORDER, dedupeKey: 'payment-settled/pa_1/evt_1' });
    expect(job?.options).toEqual({
      jobId: job?.id,
      attempts: DEFAULT_BACKOFF.maxAttempts,
      backoff: { type: 'exponential', delay: DEFAULT_BACKOFF.baseMs },
    });
    expect(store.get('row-1')?.status).toBe('enqueued');
    expect(store.get('row-1')?.jobId).toBe(job?.id);
    expect(store.get('row-future')?.status).toBe('pending');

    // A second tick finds nothing left to do and creates no new work.
    expect(await poller.tick()).toEqual({
      fetched: 0,
      enqueued: 0,
      duplicates: 0,
      retried: 0,
      parked: 0,
    });
    expect(queues.delivery.attempts).toBe(1);
  });

  it('dedupes rows sharing a dedupe key, within a tick and across ticks', async () => {
    // Bypass the store's UNIQUE(dedupe_key) emulation to simulate the queue-level safety net.
    const rows: OutboxRecord[] = [
      { ...deliveryRow('dup-1', 'same-key'), attempts: 0, availableAt: now, createdAt: now },
      { ...deliveryRow('dup-2', 'same-key'), attempts: 0, availableAt: now, createdAt: now },
    ];
    const marks: MarkAttemptInput[] = [];
    let fetches = 0;
    const store: OutboxStore = {
      async fetchDueJobs(_input: FetchDueJobsInput) {
        fetches += 1;
        // First tick: both rows. Second tick: the first row again (e.g. lost ack / re-poll).
        return fetches === 1 ? rows : fetches === 2 ? [rows[0] as OutboxRecord] : [];
      },
      async markAttempt(input) {
        marks.push(input);
      },
    };
    const queues = makeQueues();
    const poller = new OutboxPoller({ store, queues: queues as QueueRegistry, clock });

    expect(await poller.tick()).toMatchObject({ fetched: 2, enqueued: 1, duplicates: 1 });
    expect(await poller.tick()).toMatchObject({ fetched: 1, enqueued: 0, duplicates: 1 });

    expect(queues.delivery.size()).toBe(1);
    expect(marks).toHaveLength(3);
    for (const mark of marks) {
      expect(mark.outcome.kind).toBe('enqueued');
      if (mark.outcome.kind === 'enqueued') {
        expect(mark.outcome.jobId).toBe(buildJobId('deliver_order', 'same-key'));
      }
    }
    expect(marks.filter((m) => m.outcome.kind === 'enqueued' && m.outcome.duplicate)).toHaveLength(
      2,
    );
  });

  it('retries failed enqueues on the capped exponential schedule, then parks', async () => {
    const policy = { ...DEFAULT_BACKOFF, baseMs: 1_000, maxMs: 4_000, maxAttempts: 4 };
    const store = new InMemoryOutboxStore(clock);
    const queues = makeQueues();
    store.insert(deliveryRow('flaky', 'flaky-key'));
    const poller = new OutboxPoller({
      store,
      queues: queues as QueueRegistry,
      clock,
      backoff: policy,
    });

    const expectedDelays = [1_000, 2_000, 4_000]; // 8_000 would exceed the 4_000 cap
    for (const [index, delay] of expectedDelays.entries()) {
      queues.delivery.failNextAdds = 1;
      const summary = await poller.tick();
      expect(summary).toMatchObject({ retried: 1, enqueued: 0, parked: 0 });
      const row = store.get('flaky');
      expect(row?.attempts).toBe(index + 1);
      expect(row?.availableAt.getTime()).toBe(now.getTime() + delay);
      expect(row?.lastError).toContain('simulated queue failure');
      // Not due yet: a tick before availableAt does nothing.
      expect(await poller.tick()).toMatchObject({ fetched: 0 });
      now = new Date(row?.availableAt.getTime() ?? 0);
    }

    // Fourth failure exhausts maxAttempts=4 -> parked, never retried automatically.
    queues.delivery.failNextAdds = 1;
    expect(await poller.tick()).toMatchObject({ parked: 1, retried: 0 });
    expect(store.get('flaky')?.status).toBe('parked');
    expect(store.get('flaky')?.attempts).toBe(4);
    now = new Date(now.getTime() + 60 * 60_000);
    expect(await poller.tick()).toMatchObject({ fetched: 0 });
    expect(queues.delivery.size()).toBe(0);
  });

  it('recovers: a retry that succeeds enqueues once', async () => {
    const store = new InMemoryOutboxStore(clock);
    const queues = makeQueues();
    store.insert(deliveryRow('recover', 'recover-key'));
    const poller = new OutboxPoller({ store, queues: queues as QueueRegistry, clock });
    queues.delivery.failNextAdds = 1;
    await poller.tick();
    now = new Date(now.getTime() + DEFAULT_BACKOFF.baseMs);
    expect(await poller.tick()).toMatchObject({ enqueued: 1 });
    expect(store.get('recover')?.status).toBe('enqueued');
    expect(queues.delivery.size()).toBe(1);
  });

  it('parks poisoned rows: bad payload, type/queue mismatch, tenant mismatch', async () => {
    const store = new InMemoryOutboxStore(clock);
    const queues = makeQueues();
    store.insert({ ...deliveryRow('bad-payload', 'k1'), payload: { type: 'deliver_order' } });
    store.insert({ ...deliveryRow('wrong-type', 'k2'), type: 'send_order_email' });
    store.insert({ ...deliveryRow('wrong-queue', 'k3'), queue: QUEUE_NAMES.reconciliation });
    store.insert({
      ...deliveryRow('tenant', 'k4', STORE_A),
      payload: { type: 'deliver_order', storeId: STORE_B, orderId: ORDER, entitlementIds: [ENT] },
    });
    store.insert({ ...deliveryRow('bad-key', ' padded'), dedupeKey: ' padded' });

    const poller = new OutboxPoller({ store, queues: queues as QueueRegistry, clock });
    expect(await poller.tick()).toMatchObject({ fetched: 5, parked: 5, enqueued: 0 });
    expect(store.get('bad-payload')?.lastError).toContain('invalid payload');
    expect(store.get('wrong-type')?.lastError).toContain('does not match row type');
    expect(store.get('wrong-queue')?.lastError).toContain('belongs on queue');
    expect(store.get('tenant')?.lastError).toContain('tenant scope violation');
    expect(store.get('bad-key')?.lastError).toContain('invalid dedupe key');
    for (const queue of Object.values(queues)) {
      expect(queue.size()).toBe(0);
    }
  });

  it('start() polls on the interval and stop() drains the in-flight tick', async () => {
    vi.useFakeTimers();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const events: string[] = [];
    const row: OutboxRecord = {
      ...deliveryRow('slow', 'slow-key'),
      attempts: 0,
      availableAt: now,
      createdAt: now,
    };
    let fetchCount = 0;
    const store: OutboxStore = {
      async fetchDueJobs() {
        fetchCount += 1;
        events.push(`fetch:${fetchCount}`);
        if (fetchCount === 1) {
          await gate; // hold the first tick open
          return [row];
        }
        return [];
      },
      async markAttempt(input) {
        events.push(`mark:${input.outcome.kind}`);
      },
    };
    const queues = makeQueues();
    const poller = new OutboxPoller({
      store,
      queues: queues as QueueRegistry,
      clock,
      pollIntervalMs: 50,
    });

    poller.start();
    poller.start(); // idempotent
    expect(poller.isRunning).toBe(true);
    await vi.advanceTimersByTimeAsync(0); // first tick fires immediately and blocks on the gate
    expect(fetchCount).toBe(1);

    let stopped = false;
    const stopping = poller.stop().then(() => {
      stopped = true;
      events.push('stopped');
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(stopped).toBe(false); // still draining
    release?.();
    await stopping;

    expect(events).toEqual(['fetch:1', 'mark:enqueued', 'stopped']);
    expect(queues.delivery.size()).toBe(1);
    expect(poller.isRunning).toBe(false);

    // No further polling after stop, even as time passes.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchCount).toBe(1);
    await poller.stop(); // idempotent
  });

  it('keeps polling on the interval while running and survives a throwing store', async () => {
    vi.useFakeTimers();
    let fetchCount = 0;
    const store: OutboxStore = {
      async fetchDueJobs() {
        fetchCount += 1;
        if (fetchCount === 2) {
          throw new Error('transient db error');
        }
        return [];
      },
      async markAttempt() {},
    };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const poller = new OutboxPoller({
      store,
      queues: makeQueues() as QueueRegistry,
      clock,
      logger,
      pollIntervalMs: 100,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(350);
    expect(fetchCount).toBeGreaterThanOrEqual(4);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(poller.isRunning).toBe(true);
    await poller.stop();
  });
});
