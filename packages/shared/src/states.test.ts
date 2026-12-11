import { describe, expect, it } from 'vitest';

import {
  CREDENTIAL_STATES,
  CREDENTIAL_TRANSITIONS,
  InvalidTransitionError,
  ORDER_STATES,
  ORDER_TERMINAL_STATES,
  ORDER_TRANSITIONS,
  PAYMENT_STATES,
  PAYMENT_TERMINAL_STATES,
  PAYMENT_TRANSITIONS,
  REFUND_STATES,
  REFUND_TRANSITIONS,
  assertTransition,
  canTransition,
  canTransitionCredential,
  canTransitionOrder,
  canTransitionPayment,
  canTransitionRefund,
  isTerminal,
} from './states.js';

describe('transition tables are well-formed', () => {
  it.each([
    ['order', ORDER_STATES, ORDER_TRANSITIONS],
    ['payment', PAYMENT_STATES, PAYMENT_TRANSITIONS],
    ['credential', CREDENTIAL_STATES, CREDENTIAL_TRANSITIONS],
    ['refund', REFUND_STATES, REFUND_TRANSITIONS],
  ] as const)(
    '%s: every state has an entry and targets are known states',
    (_name, states, table) => {
      for (const state of states) {
        expect(Object.hasOwn(table, state)).toBe(true);
        for (const target of table[state as keyof typeof table] as readonly string[]) {
          expect(states as readonly string[]).toContain(target);
          expect(target).not.toBe(state); // no self-loops
        }
      }
      expect(Object.keys(table).sort()).toEqual([...states].sort());
    },
  );
});

describe('order transitions', () => {
  it('follows the happy path pending_payment -> paid -> fulfilled', () => {
    expect(canTransitionOrder('pending_payment', 'paid')).toBe(true);
    expect(canTransitionOrder('paid', 'fulfilled')).toBe(true);
  });

  it('cannot skip payment or regress', () => {
    expect(canTransitionOrder('pending_payment', 'fulfilled')).toBe(false);
    expect(canTransitionOrder('fulfilled', 'paid')).toBe(false);
    expect(canTransitionOrder('paid', 'pending_payment')).toBe(false);
  });

  it('routes late payments on expired orders to the exception flow only', () => {
    expect(canTransitionOrder('expired', 'paid')).toBe(false);
    expect(canTransitionOrder('expired', 'payment_exception')).toBe(true);
    expect(canTransitionOrder('payment_exception', 'paid')).toBe(true);
  });

  it('has fulfilled and cancelled as terminal states', () => {
    expect(ORDER_TERMINAL_STATES).toEqual(['fulfilled', 'cancelled']);
  });
});

describe('payment transitions', () => {
  it('never regresses a settled payment', () => {
    for (const state of PAYMENT_STATES) {
      expect(canTransitionPayment('settled', state)).toBe(false);
    }
    expect(isTerminal(PAYMENT_TRANSITIONS, 'settled')).toBe(true);
    expect(PAYMENT_TERMINAL_STATES).toEqual(['settled']);
  });

  it('allows created -> pending -> settled and direct created -> settled', () => {
    expect(canTransitionPayment('created', 'pending')).toBe(true);
    expect(canTransitionPayment('pending', 'settled')).toBe(true);
    expect(canTransitionPayment('created', 'settled')).toBe(true);
  });

  it('sends late/partial payments to exception, resolvable manually', () => {
    expect(canTransitionPayment('expired', 'settled')).toBe(false);
    expect(canTransitionPayment('expired', 'exception')).toBe(true);
    expect(canTransitionPayment('exception', 'settled')).toBe(true);
    expect(canTransitionPayment('exception', 'pending')).toBe(false);
  });
});

describe('credential transitions', () => {
  it('supports retry after issue_failed and revocation only from active', () => {
    expect(canTransitionCredential('unclaimed', 'issuing')).toBe(true);
    expect(canTransitionCredential('issuing', 'issue_failed')).toBe(true);
    expect(canTransitionCredential('issue_failed', 'issuing')).toBe(true);
    expect(canTransitionCredential('active', 'revoked')).toBe(true);
    expect(canTransitionCredential('unclaimed', 'active')).toBe(false);
    expect(canTransitionCredential('revoked', 'active')).toBe(false);
  });
});

describe('refund transitions', () => {
  it('tracks refund_pending -> refunded separately and allows re-request after rejection', () => {
    expect(canTransitionRefund('none', 'refund_pending')).toBe(true);
    expect(canTransitionRefund('refund_pending', 'refunded')).toBe(true);
    expect(canTransitionRefund('refund_rejected', 'refund_pending')).toBe(true);
    expect(canTransitionRefund('none', 'refunded')).toBe(false);
    expect(canTransitionRefund('refunded', 'none')).toBe(false);
  });
});

describe('assertTransition', () => {
  it('throws a typed error with machine/from/to', () => {
    expect(() => assertTransition('order', ORDER_TRANSITIONS, 'fulfilled', 'paid')).toThrow(
      InvalidTransitionError,
    );
    try {
      assertTransition('payment', PAYMENT_TRANSITIONS, 'settled', 'failed');
    } catch (error) {
      const err = error as InvalidTransitionError;
      expect(err.machine).toBe('payment');
      expect(err.from).toBe('settled');
      expect(err.to).toBe('failed');
      expect(err.message).toBe('invalid payment transition: settled -> failed');
    }
    expect(() =>
      assertTransition('order', ORDER_TRANSITIONS, 'pending_payment', 'paid'),
    ).not.toThrow();
  });

  it('canTransition tolerates unknown states defensively', () => {
    expect(canTransition(ORDER_TRANSITIONS, 'bogus' as never, 'paid')).toBe(false);
  });
});
