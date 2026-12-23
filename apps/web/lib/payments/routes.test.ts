import { describe, expect, it } from 'vitest';

import {
  PAYMENTS_ERROR_MESSAGES,
  parsePaymentsFlags,
  paymentAccountsPath,
  paymentsErrorForStatus,
} from './routes';

const STORE_ID = '0b9af5c6-9f5e-4a39-9a26-0a2cf8c7d101';

describe('paymentAccountsPath', () => {
  it('builds the bare path', () => {
    expect(paymentAccountsPath(STORE_ID)).toBe(`/dashboard/${STORE_ID}/payments`);
  });

  it('carries one-shot flags', () => {
    expect(paymentAccountsPath(STORE_ID, { created: true })).toBe(
      `/dashboard/${STORE_ID}/payments?created=1`,
    );
    expect(paymentAccountsPath(STORE_ID, { saved: true, error: 'conflict' })).toBe(
      `/dashboard/${STORE_ID}/payments?saved=1&error=conflict`,
    );
  });
});

describe('parsePaymentsFlags', () => {
  it('reads known flags and ignores unknown error codes', () => {
    expect(parsePaymentsFlags({ created: '1', error: 'conflict' })).toEqual({
      created: true,
      saved: false,
      error: 'conflict',
    });
    expect(parsePaymentsFlags({ error: 'nope', saved: '1' })).toEqual({
      created: false,
      saved: true,
      error: undefined,
    });
    expect(parsePaymentsFlags({})).toEqual({ created: false, saved: false, error: undefined });
  });

  it('takes the first value of a repeated parameter', () => {
    expect(parsePaymentsFlags({ error: ['forbidden', 'failed'] }).error).toBe('forbidden');
  });
});

describe('paymentsErrorForStatus', () => {
  it('maps the API statuses the status actions can see', () => {
    expect(paymentsErrorForStatus(403)).toBe('forbidden');
    expect(paymentsErrorForStatus(404)).toBe('not_found');
    expect(paymentsErrorForStatus(409)).toBe('conflict');
    expect(paymentsErrorForStatus(500)).toBe('failed');
    expect(paymentsErrorForStatus(429)).toBe('failed');
  });

  it('every code has a message', () => {
    for (const code of ['forbidden', 'not_found', 'conflict', 'failed'] as const) {
      expect(PAYMENTS_ERROR_MESSAGES[code].length).toBeGreaterThan(0);
    }
  });
});
