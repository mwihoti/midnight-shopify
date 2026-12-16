import { describe, expect, it } from 'vitest';

import { decideSettlement, type SettlementAttemptState } from './settlement.js';

function attempt(overrides: Partial<SettlementAttemptState> = {}): SettlementAttemptState {
  return {
    status: 'created',
    expectedAmountBaseUnits: 10_000_000n,
    asset: 'USDC',
    network: 'base-sepolia',
    ...overrides,
  };
}

describe('decideSettlement', () => {
  it('settles on an exact asset/network/amount match', () => {
    const decision = decideSettlement(attempt(), {
      state: 'settled',
      received: { amountBaseUnits: 10_000_000n, asset: 'USDC', network: 'base-sepolia' },
    });
    expect(decision).toMatchObject({
      paymentStatus: 'settled',
      orderStatus: 'paid',
      reason: 'exact_match',
      settledAmountBaseUnits: '10000000',
    });
  });

  it('never regresses an already-settled attempt, whatever the report says', () => {
    const decision = decideSettlement(attempt({ status: 'settled' }), {
      state: 'failed',
    });
    expect(decision).toEqual({ paymentStatus: 'settled', reason: 'already_settled' });
  });

  it('underpayment becomes a payment_exception, never paid', () => {
    const decision = decideSettlement(attempt(), {
      state: 'settled',
      received: { amountBaseUnits: 9_000_000n, asset: 'USDC', network: 'base-sepolia' },
    });
    expect(decision).toMatchObject({
      paymentStatus: 'exception',
      orderStatus: 'payment_exception',
      reason: 'underpaid',
    });
  });

  it('overpayment becomes a payment_exception, never paid', () => {
    const decision = decideSettlement(attempt(), {
      state: 'settled',
      received: { amountBaseUnits: 11_000_000n, asset: 'USDC', network: 'base-sepolia' },
    });
    expect(decision.reason).toBe('overpaid');
    expect(decision.paymentStatus).toBe('exception');
  });

  it('wrong asset/network on an otherwise exact amount is an exception, not settled', () => {
    const decision = decideSettlement(attempt(), {
      state: 'settled',
      received: { amountBaseUnits: 10_000_000n, asset: 'USDT', network: 'base-sepolia' },
    });
    expect(decision.reason).toBe('asset_or_network_mismatch');
    expect(decision.paymentStatus).toBe('exception');
  });

  it('a settled report with no received amount is an exception', () => {
    const decision = decideSettlement(attempt(), { state: 'settled' });
    expect(decision.reason).toBe('missing_received_amount');
    expect(decision.paymentStatus).toBe('exception');
  });

  it('a partial-payment style report (reported as exception) stays an exception', () => {
    const decision = decideSettlement(attempt({ status: 'pending' }), { state: 'exception' });
    expect(decision).toMatchObject({
      paymentStatus: 'exception',
      orderStatus: 'payment_exception',
    });
  });

  it('expiry transitions a created attempt straight to expired, with no order move', () => {
    const decision = decideSettlement(attempt(), { state: 'expired' });
    expect(decision).toMatchObject({
      paymentStatus: 'expired',
      orderStatus: undefined,
      reason: 'provider_reported_expired',
    });
  });

  it('an invalid direct transition is coerced to exception when the FSM allows it', () => {
    // `failed` cannot go directly back to `pending`, but can go to `exception`.
    const decision = decideSettlement(attempt({ status: 'failed' }), { state: 'pending' });
    expect(decision).toMatchObject({
      paymentStatus: 'exception',
      orderStatus: 'payment_exception',
      reason: 'forced_exception_invalid_transition',
    });
  });

  it('reports a no-op when the attempt is already exception and another exception report arrives', () => {
    // PAYMENT_TRANSITIONS.exception = ['settled', 'failed'] - it does not list itself, so a repeat
    // exception report can neither move nor be coerced; the decision must be a true no-op.
    const decision = decideSettlement(attempt({ status: 'exception' }), { state: 'exception' });
    expect(decision).toEqual({ paymentStatus: 'exception', reason: 'no_valid_transition' });
  });
});
