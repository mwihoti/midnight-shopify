/**
 * Settlement decision logic (plan section 6, step 4). Pure: takes the CURRENT payment-attempt state
 * plus a normalized provider report (a webhook's `VerifiedEvent` or a poll's `InvoiceStatus`, both
 * from `@veilcommerce/payments`) and decides what the new `payment_attempts.status` /
 * `orders.status` should be - it never touches a database. The caller (the webhook handler and the
 * worker's reconciliation sweep, `docs/M3_DESIGN.md`) applies the decision through
 * `paymentAttemptsRepository.transition` / `ordersRepository.transition`, which re-enforce the same
 * guard (`canTransitionPayment`/`canTransitionOrder`) at write time.
 *
 * The one rule this file exists to make impossible to get wrong (plan section 6, step 4 and the M3
 * acceptance gate - "incorrect amounts cannot fulfill"): a payment is `settled` ONLY when the
 * provider's reported `received` amount EXACTLY matches `expected` on asset, network and amount.
 * Partial, excess, wrong-asset and wrong-network payments are never fulfilled automatically; they
 * become `exception` for an operator to resolve (`payment_exception` on the order).
 */
import { type PaymentState, canTransitionPayment } from '@veilcommerce/shared';

export interface SettlementAttemptState {
  status: PaymentState;
  expectedAmountBaseUnits: bigint;
  asset: string;
  network: string;
}

/** What the provider reported, normalized the same way whether it came from a webhook or a poll. */
export interface SettlementReport {
  state: PaymentState;
  received?: { amountBaseUnits: bigint; asset: string; network: string } | undefined;
}

export interface SettlementDecision {
  /** The `payment_attempts.status` to move to. Equal to the current status when nothing changes. */
  paymentStatus: PaymentState;
  /** Set only when the payment attempt's own status is moving; omitted on a no-op. */
  orderStatus?: 'paid' | 'payment_exception' | undefined;
  /** Set only on the move into `settled`: the exact amount to record. */
  settledAmountBaseUnits?: string | undefined;
  /** Machine-readable reason, for the audit trail and for tests. */
  reason:
    | 'already_settled'
    | 'exact_match'
    | 'missing_received_amount'
    | 'asset_or_network_mismatch'
    | 'underpaid'
    | 'overpaid'
    | 'provider_reported_pending'
    | 'provider_reported_expired'
    | 'provider_reported_failed'
    | 'provider_reported_exception'
    | 'provider_reported_created'
    | 'forced_exception_invalid_transition'
    | 'no_valid_transition';
}

/**
 * Decide the next payment/order state from a provider report. Never regresses a `settled`
 * attempt (plan section 6, step 4: "out-of-order provider events must be reconciled ... rather than
 * overwriting state blindly" - `@veilcommerce/shared`'s `PAYMENT_TRANSITIONS` already makes
 * `settled` terminal; this function short-circuits before even computing a desired state).
 */
export function decideSettlement(
  attempt: SettlementAttemptState,
  report: SettlementReport,
): SettlementDecision {
  if (attempt.status === 'settled') {
    return { paymentStatus: 'settled', reason: 'already_settled' };
  }

  let desired: PaymentState;
  let reason: SettlementDecision['reason'];
  let settledAmountBaseUnits: string | undefined;

  if (report.state === 'settled') {
    if (!report.received) {
      desired = 'exception';
      reason = 'missing_received_amount';
    } else if (
      report.received.asset !== attempt.asset ||
      report.received.network !== attempt.network
    ) {
      desired = 'exception';
      reason = 'asset_or_network_mismatch';
    } else if (report.received.amountBaseUnits !== attempt.expectedAmountBaseUnits) {
      desired = 'exception';
      reason =
        report.received.amountBaseUnits < attempt.expectedAmountBaseUnits
          ? 'underpaid'
          : 'overpaid';
    } else {
      desired = 'settled';
      reason = 'exact_match';
      settledAmountBaseUnits = report.received.amountBaseUnits.toString();
    }
  } else {
    desired = report.state;
    reason = `provider_reported_${report.state}` as SettlementDecision['reason'];
  }

  if (!canTransitionPayment(attempt.status, desired)) {
    if (canTransitionPayment(attempt.status, 'exception')) {
      desired = 'exception';
      reason = 'forced_exception_invalid_transition';
    } else {
      return { paymentStatus: attempt.status, reason: 'no_valid_transition' };
    }
  }

  return {
    paymentStatus: desired,
    orderStatus:
      desired === 'settled' ? 'paid' : desired === 'exception' ? 'payment_exception' : undefined,
    settledAmountBaseUnits,
    reason,
  };
}
