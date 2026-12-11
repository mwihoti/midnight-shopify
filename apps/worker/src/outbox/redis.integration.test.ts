/**
 * Real-Redis dedupe check. Resolves REDIS_URL the same way the worker process does: the shell
 * environment first, then the repo-root `.env` (dotenv never overrides exported variables), and
 * only then the infra compose default. Running against "whatever listens on 6379" is never
 * silently assumed when `.env` points elsewhere (the test calls `queue.obliterate`).
 *
 * When Redis is not reachable the suite SKIPS LOUDLY on developer machines, but FAILS when
 * CI=true: the compose-backed CI job provides Redis, so a skip there is a configuration bug.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import { config as loadDotenv } from 'dotenv';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';

import { buildJobId } from '../dedupe.js';
import { QUEUE_NAMES, type QueueName, type QueueRegistry } from '../queues.js';
import { BullmqQueue } from './bullmq-queue.js';
import { InMemoryOutboxStore } from './in-memory-store.js';
import { OutboxPoller } from './poller.js';

loadDotenv({ path: resolve(import.meta.dirname, '../../../../.env'), quiet: true });

const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
const REQUIRED =
  process.env['CI'] !== undefined && !['', '0', 'false'].includes(process.env['CI'].toLowerCase());
const STORE = '0f6c6c3a-2f7e-4c1a-9f0e-6b4d5a1e2c3d';
const ORDER = '7a1e9b2c-3d4f-4a5b-8c6d-7e8f9a0b1c2d';
const ENT = '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

async function probeRedis(): Promise<Redis | undefined> {
  const probe = new Redis(REDIS_URL, {
    lazyConnect: true,
    connectTimeout: 1_000,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });
  probe.on('error', () => undefined);
  try {
    await probe.connect();
    await probe.ping();
    return probe;
  } catch {
    probe.disconnect();
    return undefined;
  }
}

const probe = await probeRedis();
const redisAvailable = probe !== undefined;

if (!redisAvailable) {
  if (REQUIRED) {
    throw new Error(
      `[worker] CI=true but Redis at ${REDIS_URL} is not reachable; the real-Redis dedupe test must run in CI.`,
    );
  }
  // process.stderr directly: vitest swallows console.* output from files whose tests all skip.
  process.stderr.write(
    `\n[worker] SKIPPING real-Redis dedupe test: ${REDIS_URL} is not reachable.\n` +
      '         Start it with `docker compose -f infra/docker-compose.yml up -d redis` to run it\n' +
      '         (REDIS_URL comes from the shell, then the repo-root .env). CI fails instead of skipping.\n\n',
  );
}

describe.skipIf(!redisAvailable)('OutboxPoller against real Redis/BullMQ', () => {
  // A unique queue name per run keeps parallel/CI runs from seeing each other's jobs.
  const suffix = randomUUID().slice(0, 8);
  const queueName = `${QUEUE_NAMES.delivery}-it-${suffix}`;
  let queue: BullmqQueue | undefined;
  let connection: Redis | undefined;

  afterAll(async () => {
    // Teardown order matters: obliterate and close the queue while the shared ioredis connection
    // is still open (BullMQ does not own a user-supplied connection), then quit the connection.
    if (queue !== undefined) {
      await queue.queue.obliterate({ force: true });
      await queue.close();
    }
    if (connection !== undefined) {
      await connection.quit();
    }
    if (probe !== undefined) {
      await probe.quit();
    }
  });

  it('creates one BullMQ job for duplicate dedupe keys', async () => {
    connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    queue = new BullmqQueue(queueName as QueueName, { connection });
    // Route the delivery queue name to our uniquely-named test queue.
    const queues = { [QUEUE_NAMES.delivery]: queue } as unknown as QueueRegistry;

    const store = new InMemoryOutboxStore();
    const dedupeKey = `it/${suffix}/payment-settled`;
    const payload = {
      type: 'deliver_order',
      storeId: STORE,
      orderId: ORDER,
      entitlementIds: [ENT],
    };
    store.insert({
      id: 'r1',
      storeId: STORE,
      queue: QUEUE_NAMES.delivery,
      type: 'deliver_order',
      dedupeKey,
      payload,
    });

    const poller = new OutboxPoller({ store, queues });
    expect(await poller.tick()).toMatchObject({ enqueued: 1, duplicates: 0 });

    // Simulate a re-poll of the same logical event (lost ack / replayed webhook).
    const again = await queue.add('deliver_order', payload, {
      jobId: buildJobId('deliver_order', dedupeKey),
      attempts: 3,
      backoff: { type: 'exponential', delay: 1_000 },
    });
    expect(again.duplicate).toBe(true);

    const counts = await queue.queue.getJobCounts('waiting', 'delayed', 'active', 'prioritized');
    expect(counts['waiting'] ?? 0).toBe(1);
    expect((counts['delayed'] ?? 0) + (counts['active'] ?? 0) + (counts['prioritized'] ?? 0)).toBe(
      0,
    );
  }, 15_000);
});
