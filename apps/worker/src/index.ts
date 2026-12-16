/**
 * Worker process entrypoint (plan section 2: transactional outbox -> background worker).
 *
 * M0 shipped the delivery/credential queues as a skeleton: validate env, connect to Redis,
 * register one BullMQ Worker per queue whose processor honestly acknowledged jobs as "not
 * implemented" with no side effects, and run the OutboxPoller against an IN-MEMORY SIMULATION
 * store (empty) so the loop was exercised end to end.
 *
 * M4 (docs/M4_DESIGN.md §3-4) replaces the simulation store with `createDbOutboxStore`
 * (`@veilcommerce/db`'s real `outboxRepository`) and fills in the `delivery` queue's two
 * processors (`processSendOrderEmail`, `processDeliverOrder`, `./jobs/delivery.js`). The
 * `credential-issuance` queue stays the M0 "not implemented" stub (M5 scope) and so does the
 * `reconciliation` queue's own job types (§1: nothing yet triggers a one-off per-item
 * reconciliation job; the periodic sweep below already covers automatic reconciliation).
 *
 * M3 adds the payment reconciliation sweep (`./reconcile/payment-sweep.js`; plan section 6, step 8):
 * a periodic scan against the REAL database, independent of the outbox/BullMQ pipeline above (it is
 * not tied to any single business-event write, so there is nothing for an outbox row to dedupe
 * against). `resolveReconciliationAdapter` below only wires `fake` today - see that function's own
 * comment and docs/M3_REPORT.md for why `request-network` / `onchain-watcher` / `hushh` worker-side
 * polling is OWNER-BLOCKED follow-up, the same gap as those adapters' own live-exercise status.
 */
import { resolve } from 'node:path';

import { loadServerEnv, redactServerEnv } from '@veilcommerce/config';
import {
  createDb,
  outboxRepository,
  withServiceScope,
  type PaymentAttemptRow,
} from '@veilcommerce/db';
import { createFakeAdapter } from '@veilcommerce/payments';
import { Worker, type Job } from 'bullmq';
import { config as loadDotenv } from 'dotenv';
import { Redis } from 'ioredis';

import { DEFAULT_BACKOFF } from './backoff.js';
import { resolveEmailAdapter } from './email.js';
import {
  processDeliverOrder,
  processSendOrderEmail,
  type DeliveryJobDeps,
} from './jobs/delivery.js';
import { createLogger } from './logger.js';
import { BullmqQueue } from './outbox/bullmq-queue.js';
import { createDbOutboxStore } from './outbox/db-store.js';
import { OutboxPoller } from './outbox/poller.js';
import { ALL_QUEUE_NAMES, QUEUE_NAMES, type QueueName, type QueueRegistry } from './queues.js';
import {
  type ReconciliationAdapter,
  runPaymentReconciliationSweep,
} from './reconcile/payment-sweep.js';

loadDotenv({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

const SHUTDOWN_GRACE_MS = 15_000;
const RECONCILIATION_INTERVAL_MS = 30_000;
const DB_POOL_MAX = 5;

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

  const db = createDb(env.DATABASE_URL, { max: DB_POOL_MAX });

  if (!env.SECRET_ENCRYPTION_KEY) {
    logger.warn(
      'SECRET_ENCRYPTION_KEY is not set; send_order_email and deliver_order jobs will fail until it is',
    );
  }
  const emailAdapter = resolveEmailAdapter(env);
  const deliveryDeps: DeliveryJobDeps = {
    db,
    email: emailAdapter,
    secretEncryptionKey: env.SECRET_ENCRYPTION_KEY,
    appBaseUrl: env.APP_BASE_URL.replace(/\/+$/, ''),
  };

  const queues = Object.fromEntries(
    ALL_QUEUE_NAMES.map((name) => [name, new BullmqQueue(name, { connection })]),
  ) as Record<QueueName, BullmqQueue>;

  /** Marks the outbox row this job came from `succeeded`/`failed` - §3's "who moves it next" table. */
  async function settleOutboxRow(job: Job, outcome: 'succeeded' | 'failed', error?: string) {
    const outboxId = (job.data as { outboxId?: unknown })?.outboxId;
    if (typeof outboxId !== 'string') return;
    await withServiceScope(db, (scope) =>
      outcome === 'succeeded'
        ? outboxRepository.markSucceeded(scope, outboxId)
        : outboxRepository.markFailed(scope, outboxId, { error: error ?? 'job failed' }),
    );
  }

  const workers = ALL_QUEUE_NAMES.map((name) => {
    if (name === QUEUE_NAMES.delivery) {
      return new Worker(
        name,
        async (job: Job) => {
          if (job.name === 'send_order_email') {
            await processSendOrderEmail(deliveryDeps, job.data);
          } else if (job.name === 'deliver_order') {
            await processDeliverOrder(deliveryDeps, job.data);
          } else {
            throw new Error(`delivery queue: unknown job name "${job.name}"`);
          }
          await settleOutboxRow(job, 'succeeded');
          return { ok: true };
        },
        { connection, concurrency: env.WORKER_CONCURRENCY },
      );
    }
    return new Worker(
      name,
      async (job: Job) => {
        logger.warn(
          { queue: name, jobId: job.id, type: job.name, storeId: job.data?.storeId },
          'processor not implemented; job acknowledged without side effects (M5 scope)',
        );
        return { skipped: true, reason: 'not implemented' };
      },
      { connection, concurrency: env.WORKER_CONCURRENCY },
    );
  });
  for (const worker of workers) {
    worker.on('failed', (job, error) => {
      logger.error({ queue: worker.name, jobId: job?.id, err: error }, 'job failed');
      // Only once BullMQ has exhausted its own `attempts` (set at enqueue time, `poller.ts`) -
      // short of that, BullMQ itself retries the job and the outbox row must stay `processing`.
      if (
        worker.name === QUEUE_NAMES.delivery &&
        job &&
        job.attemptsMade >= (job.opts.attempts ?? 1)
      ) {
        void settleOutboxRow(job, 'failed', error.message).catch((settleError: unknown) =>
          logger.error({ err: settleError, jobId: job.id }, 'failed to mark outbox row failed'),
        );
      }
    });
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

  // `fake` is the only provider the reconciliation sweep polls today; the same `nodeEnv`/`appEnv`
  // guard `createFakeAdapter` itself enforces (APP_ENV=local or NODE_ENV=test) is what keeps this
  // out of a real deployment's hands. Every other provider's attempts are logged and skipped - see
  // `./reconcile/payment-sweep.js`'s file header and docs/M3_REPORT.md.
  const fakeAdapter = createFakeAdapter({
    webhookSecret: env.PAYMENT_WEBHOOK_SECRET,
    appEnv: env.APP_ENV,
    nodeEnv: env.NODE_ENV,
  });
  function resolveReconciliationAdapter(attempt: PaymentAttemptRow): ReconciliationAdapter | null {
    if (attempt.provider !== 'fake') return null;
    // `fake` has no `payment_accounts` row; `routes/v1/checkout.ts` / `routes/v1/webhooks.ts` use
    // the store's own id as `accountRef` for it, and this sweep follows the same convention.
    return { adapter: fakeAdapter, accountRef: attempt.storeId };
  }

  let sweeping = false;
  const reconciliationTimer = setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    void runPaymentReconciliationSweep({ db, resolveAdapter: resolveReconciliationAdapter, logger })
      .then((summary) => logger.debug(summary, 'reconciliation sweep'))
      .catch((error: unknown) => logger.error({ err: error }, 'reconciliation sweep failed'))
      .finally(() => {
        sweeping = false;
      });
  }, RECONCILIATION_INTERVAL_MS);
  reconciliationTimer.unref();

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
      clearInterval(reconciliationTimer);
      await poller.stop();
      await Promise.all(workers.map((worker) => worker.close()));
      await Promise.all(Object.values(queues).map((queue) => queue.close()));
      await connection.quit();
      await db.close();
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
    {
      queues: ALL_QUEUE_NAMES,
      concurrency: env.WORKER_CONCURRENCY,
      backoff: DEFAULT_BACKOFF,
      reconciliationIntervalMs: RECONCILIATION_INTERVAL_MS,
    },
    'worker started (delivery/credential queues: M0 skeleton, acknowledge only; payment reconciliation: M3, live)',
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
