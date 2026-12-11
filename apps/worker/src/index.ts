/**
 * Worker process entrypoint (plan section 2: transactional outbox -> background worker).
 *
 * M0 scope: validate env, connect to Redis, register one BullMQ Worker per queue whose processor
 * honestly acknowledges jobs as "not implemented (M4)" with no side effects, and run the
 * OutboxPoller against an IN-MEMORY SIMULATION store (empty) so the loop is exercised end to end.
 * M4 replaces the store with the @veilcommerce/db repository and fills in the processors.
 */
import { resolve } from 'node:path';

import { loadServerEnv, redactServerEnv } from '@veilcommerce/config';
import { Worker, type Job } from 'bullmq';
import { config as loadDotenv } from 'dotenv';
import { Redis } from 'ioredis';

import { DEFAULT_BACKOFF } from './backoff.js';
import { createLogger } from './logger.js';
import { BullmqQueue } from './outbox/bullmq-queue.js';
import { IN_MEMORY_OUTBOX_LABEL, InMemoryOutboxStore } from './outbox/in-memory-store.js';
import { OutboxPoller } from './outbox/poller.js';
import { ALL_QUEUE_NAMES, type QueueName, type QueueRegistry } from './queues.js';

loadDotenv({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

const SHUTDOWN_GRACE_MS = 15_000;

async function main(): Promise<void> {
  const env = loadServerEnv();
  const logger = createLogger({ level: env.LOG_LEVEL, pretty: env.NODE_ENV !== 'production' });
  logger.debug({ env: redactServerEnv(env) }, 'effective configuration');

  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null, // required by BullMQ for blocking commands
    enableReadyCheck: false,
    lazyConnect: true,
  });
  connection.on('error', (error) => logger.error({ err: error }, 'redis connection error'));
  try {
    await connection.connect();
  } catch (error) {
    connection.disconnect();
    throw new Error(
      `cannot connect to Redis at ${describeRedisTarget(env.REDIS_URL)} (${describeError(error)}). ` +
        'Start it with `docker compose -f infra/docker-compose.yml up -d redis` or fix REDIS_URL.',
      { cause: error },
    );
  }
  logger.info({ redis: describeRedisTarget(env.REDIS_URL) }, 'redis connected');

  const queues = Object.fromEntries(
    ALL_QUEUE_NAMES.map((name) => [name, new BullmqQueue(name, { connection })]),
  ) as Record<QueueName, BullmqQueue>;

  const workers = ALL_QUEUE_NAMES.map(
    (name) =>
      new Worker(
        name,
        async (job: Job) => {
          logger.warn(
            { queue: name, jobId: job.id, type: job.name, storeId: job.data?.storeId },
            'processor not implemented (M4); job acknowledged without side effects',
          );
          return { skipped: true, reason: 'not implemented (M4)' };
        },
        { connection, concurrency: env.WORKER_CONCURRENCY },
      ),
  );
  for (const worker of workers) {
    worker.on('failed', (job, error) =>
      logger.error({ queue: worker.name, jobId: job?.id, err: error }, 'job failed'),
    );
    worker.on('error', (error) => logger.error({ queue: worker.name, err: error }, 'worker error'));
  }

  // IN-MEMORY SIMULATION - not for production. Replaced by the @veilcommerce/db outbox
  // repository in M4. Starts empty, so the poller simply idles.
  const store = new InMemoryOutboxStore();
  logger.warn({ store: IN_MEMORY_OUTBOX_LABEL }, 'outbox store is a simulation; real store is M4');

  const poller = new OutboxPoller({
    store,
    queues: queues as QueueRegistry,
    logger,
    pollIntervalMs: 1_000,
    batchSize: 100,
    backoff: DEFAULT_BACKOFF,
  });
  poller.start();

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'shutting down worker: draining poller and workers');
    const forceExit = setTimeout(() => {
      logger.error({ graceMs: SHUTDOWN_GRACE_MS }, 'graceful shutdown timed out; exiting');
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    forceExit.unref();
    try {
      await poller.stop();
      await Promise.all(workers.map((worker) => worker.close()));
      await Promise.all(Object.values(queues).map((queue) => queue.close()));
      await connection.quit();
      clearTimeout(forceExit);
      logger.info('worker stopped cleanly');
      process.exit(0);
    } catch (error) {
      logger.error({ err: error }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  logger.info(
    { queues: ALL_QUEUE_NAMES, concurrency: env.WORKER_CONCURRENCY, backoff: DEFAULT_BACKOFF },
    'worker started (M0 skeleton: processors acknowledge only)',
  );
}

/** host:port only; never echo the full URL, which may embed credentials. */
function describeRedisTarget(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || '6379'}`;
  } catch {
    return '<unparseable REDIS_URL>';
  }
}

function describeError(error: unknown): string {
  if (error instanceof AggregateError && error.errors.length > 0) {
    return error.errors.map((inner) => describeError(inner)).join('; ');
  }
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? `${code} ${error.message}`.trim() : error.message;
  }
  return String(error);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
