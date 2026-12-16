/**
 * Payment reconciliation sweep (plan section 6, step 8; M3 — see the table row that separates
 * "reconciliation" from the M4 "outbox worker": this module does not go through the transactional
 * outbox at all, by design - it is a periodic SCAN, not work tied to a single business-event write,
 * so there is nothing for an outbox row to dedupe against. It talks to the database and the payment
 * adapters directly, the same way `apps/api/src/routes/v1/webhooks.ts` does.
 *
 * Two independent passes, run periodically from `index.ts`:
 *
 *  1. Expired orders (`ordersRepository.listExpiredPending`): a `pending_payment` order whose
 *     `expiresAt` has passed is moved to `expired`, and any of its payment attempts still
 *     `created`/`pending` move to `expired` with it - "an abandoned checkout must not stay payable
 *     forever" (plan section 6). This pass needs no adapter call: it is a pure timeout, independent
 *     of whatever the provider would eventually report.
 *
 *  2. Non-terminal payment attempts (`paymentAttemptsRepository.listForReconciliation`, any order,
 *     any provider): polled through `adapter.getInvoice` and the exact same `decideSettlement`
 *     (`@veilcommerce/commerce`) the webhook handler applies, so a MISSED webhook - or a
 *     chain-watched provider with no webhooks at all (`onchain-watcher`, `hushh`: see each
 *     adapter's file header) - still reaches `settled`/`exception` without waiting on an inbound
 *     call that may never arrive. `resolveAdapter` is injected (`index.ts` wires it) so this module
 *     carries no env or account-resolution logic of its own; a provider it returns `null` for is
 *     skipped and logged once, not treated as an error - today that is every provider except
 *     `fake` (docs/M3_REPORT.md: `request-network` / `onchain-watcher` / `hushh` worker-side
 *     polling is OWNER-BLOCKED follow-up, same gap as their adapters' own live-exercise status).
 *
 * Every transition below goes through `paymentAttemptsRepository.transition` /
 * `ordersRepository.transition`, which re-enforce `canTransitionPayment`/`canTransitionOrder` at
 * write time - a crash mid-sweep simply repeats work on the next tick, never leaves a half-applied
 * decision, and `decideSettlement`'s own `already_settled` short-circuit makes a settled attempt
 * immune to ever being re-polled into something else.
 */
import {
  type DbHandle,
  fulfillmentRepository,
  type OrderRow,
  ordersRepository,
  type PaymentAttemptRow,
  paymentAttemptsRepository,
  withServiceScope,
} from '@veilcommerce/db';
import {
  decideSettlement,
  formatStoredAssetAmount,
  parseStoredAssetAmount,
} from '@veilcommerce/commerce';
import type { PaymentAdapter } from '@veilcommerce/payments';

export interface ReconciliationLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

/** What to poll a non-terminal attempt with; `accountRef` is per-provider (`fake`: the store id). */
export interface ReconciliationAdapter {
  readonly adapter: PaymentAdapter;
  readonly accountRef: string;
}

export interface PaymentReconciliationSweepOptions {
  readonly db: DbHandle;
  /** `null` = this provider is not wired for worker-side polling yet; skipped, not an error. */
  readonly resolveAdapter: (attempt: PaymentAttemptRow) => ReconciliationAdapter | null;
  readonly logger?: ReconciliationLogger | undefined;
  /** Defaults to `() => new Date()`. Injectable for deterministic tests. */
  readonly now?: (() => Date) | undefined;
  readonly limit?: number | undefined;
}

export interface PaymentReconciliationSweepSummary {
  readonly expiredOrders: number;
  readonly expiredAttempts: number;
  readonly polled: number;
  readonly settled: number;
  readonly exceptioned: number;
  readonly skippedNoAdapter: number;
  readonly failed: number;
}

const EXCEPTION_REASONS = new Set([
  'underpaid',
  'overpaid',
  'asset_or_network_mismatch',
  'missing_received_amount',
]);

/** Moves one abandoned order, and every still-open attempt under it, to `expired`. */
async function expireOrder(db: DbHandle, order: OrderRow): Promise<number> {
  return withServiceScope(db, async (scope) => {
    await ordersRepository.transition(scope, order.id, 'expired', {}, order.storeId);
    const attempts = await paymentAttemptsRepository.listForOrder(scope, order.storeId, order.id);
    let expiredAttempts = 0;
    for (const attempt of attempts) {
      if (attempt.status === 'created' || attempt.status === 'pending') {
        await paymentAttemptsRepository.transition(scope, attempt.storeId, attempt.id, 'expired');
        expiredAttempts += 1;
      }
    }
    return expiredAttempts;
  });
}

/** Polls one attempt's authoritative state and applies the same decision `webhooks.ts` would. */
async function pollAttempt(
  db: DbHandle,
  attempt: PaymentAttemptRow,
  target: ReconciliationAdapter,
): Promise<{ reason: string }> {
  const status = await target.adapter.getInvoice(target.accountRef, attempt.providerInvoiceId);
  const expected = parseStoredAssetAmount(attempt.asset, attempt.network, attempt.expectedAmount);
  const decision = decideSettlement(
    {
      status: attempt.status,
      expectedAmountBaseUnits: expected.amountBaseUnits,
      asset: attempt.asset,
      network: attempt.network,
    },
    {
      state: status.state,
      received: status.received
        ? {
            amountBaseUnits: status.received.amountBaseUnits,
            asset: status.received.asset,
            network: status.received.network,
          }
        : undefined,
    },
  );

  await withServiceScope(db, async (scope) => {
    if (decision.paymentStatus !== attempt.status) {
      await paymentAttemptsRepository.transition(
        scope,
        attempt.storeId,
        attempt.id,
        decision.paymentStatus,
        {
          settledAmount:
            decision.paymentStatus === 'settled' && status.received
              ? formatStoredAssetAmount(status.received)
              : undefined,
        },
      );
    }
    if (decision.orderStatus) {
      await ordersRepository.transition(
        scope,
        attempt.orderId,
        decision.orderStatus,
        {},
        attempt.storeId,
      );
      // Same fulfilment step `routes/v1/webhooks.ts` runs on settlement (M4 design, docs/
      // M4_DESIGN.md §2) - idempotent, so a sweep that races a webhook for the same order never
      // double-mints entitlements or outbox rows.
      if (decision.orderStatus === 'paid') {
        await fulfillmentRepository.fulfillOrder(scope, attempt.storeId, attempt.orderId);
      }
    }
  });

  return { reason: decision.reason };
}

export async function runPaymentReconciliationSweep(
  options: PaymentReconciliationSweepOptions,
): Promise<PaymentReconciliationSweepSummary> {
  const { db, resolveAdapter, logger } = options;
  const now = (options.now ?? (() => new Date()))();
  const limit = options.limit ?? 100;

  let expiredOrders = 0;
  let expiredAttempts = 0;
  const due = await withServiceScope(db, (scope) =>
    ordersRepository.listExpiredPending(scope, now, limit),
  );
  for (const order of due) {
    expiredAttempts += await expireOrder(db, order);
    expiredOrders += 1;
  }

  let polled = 0;
  let settled = 0;
  let exceptioned = 0;
  let skippedNoAdapter = 0;
  let failed = 0;
  const warnedProviders = new Set<string>();
  const candidates = await withServiceScope(db, (scope) =>
    paymentAttemptsRepository.listForReconciliation(scope, limit),
  );
  for (const attempt of candidates) {
    const target = resolveAdapter(attempt);
    if (!target) {
      skippedNoAdapter += 1;
      if (!warnedProviders.has(attempt.provider)) {
        warnedProviders.add(attempt.provider);
        logger?.warn(
          { provider: attempt.provider },
          'reconciliation: no worker-side adapter wired for this provider yet',
        );
      }
      continue;
    }
    polled += 1;
    try {
      const { reason } = await pollAttempt(db, attempt, target);
      if (reason === 'exact_match') settled += 1;
      else if (EXCEPTION_REASONS.has(reason)) exceptioned += 1;
      logger?.info(
        { provider: attempt.provider, paymentAttemptId: attempt.id, reason },
        'reconciliation: polled payment attempt',
      );
    } catch (error) {
      failed += 1;
      logger?.error(
        { provider: attempt.provider, paymentAttemptId: attempt.id, err: error },
        'reconciliation: poll failed',
      );
    }
  }

  return { expiredOrders, expiredAttempts, polled, settled, exceptioned, skippedNoAdapter, failed };
}
