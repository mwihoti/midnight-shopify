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
