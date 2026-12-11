/**
 * State enums and transition guard tables (plan section 6). Pure data + `canTransition`.
 *
 * Settled payments never regress; out-of-order provider events must be reconciled by the caller
 * using these tables rather than overwriting state blindly.
 */

export const ORDER_STATES = [
  'pending_payment',
  'paid',
  'fulfilled',
  'expired',
  'cancelled',
  'payment_exception',
] as const;
export type OrderState = (typeof ORDER_STATES)[number];

export const PAYMENT_STATES = [
  'created',
  'pending',
  'settled',
  'expired',
  'failed',
  'exception',
] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

export const CREDENTIAL_STATES = [
  'unclaimed',
  'issuing',
  'active',
  'revoked',
  'issue_failed',
] as const;
export type CredentialState = (typeof CREDENTIAL_STATES)[number];

export const REFUND_STATES = ['none', 'refund_pending', 'refunded', 'refund_rejected'] as const;
export type RefundState = (typeof REFUND_STATES)[number];

export type TransitionTable<S extends string> = Readonly<Record<S, ReadonlyArray<S>>>;

export const ORDER_TRANSITIONS: TransitionTable<OrderState> = {
  pending_payment: ['paid', 'expired', 'cancelled', 'payment_exception'],
  paid: ['fulfilled', 'payment_exception'],
  // Operator resolves exceptions manually: confirm as paid or cancel.
  payment_exception: ['paid', 'cancelled'],
  // A late payment on an expired order is an exception, never automatic fulfilment.
  expired: ['payment_exception'],
  fulfilled: [],
  cancelled: [],
};

export const PAYMENT_TRANSITIONS: TransitionTable<PaymentState> = {
  created: ['pending', 'settled', 'expired', 'failed', 'exception'],
  pending: ['settled', 'expired', 'failed', 'exception'],
  // Late / partial / wrong-chain payments after expiry or failure become exceptions.
  expired: ['exception'],
  failed: ['exception'],
  // Manual resolution of an exception may confirm settlement or declare failure.
  exception: ['settled', 'failed'],
  // Terminal: never regress a settled payment (out-of-order events are ignored).
  settled: [],
};

export const CREDENTIAL_TRANSITIONS: TransitionTable<CredentialState> = {
  unclaimed: ['issuing'],
  issuing: ['active', 'issue_failed'],
  issue_failed: ['issuing'],
  active: ['revoked'],
  revoked: [],
};

export const REFUND_TRANSITIONS: TransitionTable<RefundState> = {
  none: ['refund_pending'],
  refund_pending: ['refunded', 'refund_rejected'],
  refund_rejected: ['refund_pending'],
  refunded: [],
};

export function canTransition<S extends string>(
  table: TransitionTable<S>,
  from: S,
  to: S,
): boolean {
  const allowed = table[from];
  return allowed !== undefined && allowed.includes(to);
}

export class InvalidTransitionError extends Error {
  override readonly name = 'InvalidTransitionError';
  constructor(
    readonly machine: string,
    readonly from: string,
    readonly to: string,
  ) {
    super(`invalid ${machine} transition: ${from} -> ${to}`);
  }
}

export function assertTransition<S extends string>(
  machine: string,
  table: TransitionTable<S>,
  from: S,
  to: S,
): void {
  if (!canTransition(table, from, to)) {
    throw new InvalidTransitionError(machine, from, to);
  }
}

export function isTerminal<S extends string>(table: TransitionTable<S>, state: S): boolean {
  return table[state].length === 0;
}

export const canTransitionOrder = (from: OrderState, to: OrderState): boolean =>
  canTransition(ORDER_TRANSITIONS, from, to);
export const canTransitionPayment = (from: PaymentState, to: PaymentState): boolean =>
  canTransition(PAYMENT_TRANSITIONS, from, to);
export const canTransitionCredential = (from: CredentialState, to: CredentialState): boolean =>
  canTransition(CREDENTIAL_TRANSITIONS, from, to);
export const canTransitionRefund = (from: RefundState, to: RefundState): boolean =>
  canTransition(REFUND_TRANSITIONS, from, to);

export const ORDER_TERMINAL_STATES: ReadonlyArray<OrderState> = ORDER_STATES.filter((s) =>
  isTerminal(ORDER_TRANSITIONS, s),
);
export const PAYMENT_TERMINAL_STATES: ReadonlyArray<PaymentState> = PAYMENT_STATES.filter((s) =>
  isTerminal(PAYMENT_TRANSITIONS, s),
);
