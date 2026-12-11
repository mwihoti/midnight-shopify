import type { InvoiceStatus } from '@veilcommerce/payments';
import { AppError, type PaymentState } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import { createInvoiceWatcher, watchInvoice } from '../../src/server/watcher.js';

const EXP = new Date('2030-01-01T00:30:00Z');

function status(state: PaymentState, final: boolean): InvoiceStatus {
  return {
    provider: 'hushh',
    accountRef: 'acct',
    providerInvoiceId: 'hushh1:x',
    state,
    expected: { asset: 'NIGHT', network: 'midnight-undeployed', amountBaseUnits: 1n, decimals: 6 },
    final,
    expiresAt: EXP,
    fetchedAt: new Date(),
  };
}

/** Fake adapter replaying a script of statuses / errors; fake clock advanced by the fake sleep. */
function harness(script: Array<InvoiceStatus | Error>) {
  let i = 0;
  let nowMs = Date.parse('2030-01-01T00:00:00Z');
  const sleeps: number[] = [];
  const adapter = {
    getInvoice: async () => {
      const step = script[Math.min(i, script.length - 1)]!;
      i += 1;
      if (step instanceof Error) throw step;
      return step;
    },
  };
  const sleep = async (ms: number) => {
    sleeps.push(ms);
    nowMs += ms;
  };
  return {
    adapter,
    sleep,
    sleeps,
    now: () => new Date(nowMs),
    setNow: (ms: number) => {
      nowMs = ms;
    },
    calls: () => i,
  };
}

describe('invoice watcher', () => {
  it('polls with exponential backoff until a terminal state and reports each update', async () => {
    const h = harness([
      status('pending', false),
      status('pending', false),
      status('pending', false),
      status('settled', true),
    ]);
    const seen: PaymentState[] = [];
    const r = await watchInvoice({
      adapter: h.adapter,
      accountRef: 'acct',
      invoiceId: 'hushh1:x',
      intervalMs: 1000,
      maxIntervalMs: 3000,
      sleep: h.sleep,
      now: h.now,
      onUpdate: (s) => seen.push(s.state),
    });
    expect(r).toMatchObject({ polls: 4, timedOut: false });
    expect(r.status.state).toBe('settled');
    expect(seen).toEqual(['pending', 'pending', 'pending', 'settled']);
    expect(h.sleeps).toEqual([1000, 2000, 3000]);
  });

  it.each<PaymentState>(['exception', 'failed'])(
    'stops at terminal state %s even if final=false',
    async (state) => {
      const h = harness([status(state, false)]);
      const r = await watchInvoice({
        adapter: h.adapter,
        accountRef: 'a',
        invoiceId: 'i',
        sleep: h.sleep,
        now: h.now,
      });
      expect(r.status.state).toBe(state);
      expect(h.sleeps).toEqual([]);
    },
  );

  it('keeps polling a non-final expired through the late-deposit grace and stops at its end', async () => {
    // Expired at EXP but not final: poll again, backoff clamped so the last poll lands at EXP + grace.
    const h = harness([
      status('expired', false),
      status('expired', false),
      status('expired', false),
      status('expired', true),
    ]);
    h.setNow(EXP.getTime());
    const r = await watchInvoice({
      adapter: h.adapter,
      accountRef: 'a',
      invoiceId: 'i',
      intervalMs: 10_000,
      maxIntervalMs: 10_000,
      lateGraceMs: 25_000,
      sleep: h.sleep,
      now: h.now,
    });
    expect(h.sleeps).toEqual([10_000, 10_000, 5_000]);
    expect(h.now().getTime()).toBe(EXP.getTime() + 25_000);
    expect(r).toMatchObject({ polls: 4, timedOut: false });
    expect(r.status).toMatchObject({ state: 'expired', final: true });
  });

  it('a deposit landing during the grace is observed and ends the watch as exception', async () => {
    const h = harness([status('expired', false), status('exception', true)]);
    h.setNow(EXP.getTime());
    const r = await watchInvoice({
      adapter: h.adapter,
      accountRef: 'a',
      invoiceId: 'i',
      intervalMs: 10_000,
      maxIntervalMs: 10_000,
      lateGraceMs: 120_000,
      sleep: h.sleep,
      now: h.now,
    });
    expect(h.sleeps).toEqual([10_000]);
    expect(r.status.state).toBe('exception');
  });

  it('lateGraceMs: 0 makes the poll at expiry the last one (adapter reports final)', async () => {
    const h = harness([status('pending', false), status('expired', true)]);
    h.setNow(EXP.getTime() - 500);
    const r = await watchInvoice({
      adapter: h.adapter,
      accountRef: 'a',
      invoiceId: 'i',
      lateGraceMs: 0,
      sleep: h.sleep,
      now: h.now,
    });
    expect(h.sleeps).toEqual([500]);
    expect(r.status.state).toBe('expired');
  });

  it('retries transient UPSTREAM_UNAVAILABLE errors and rethrows anything else immediately', async () => {
    const transient = new AppError('UPSTREAM_UNAVAILABLE');
    const h = harness([transient, transient, status('settled', true)]);
    const errors: number[] = [];
    const r = await watchInvoice({
      adapter: h.adapter,
      accountRef: 'a',
      invoiceId: 'i',
      intervalMs: 500,
      sleep: h.sleep,
      now: h.now,
      onError: (_e, attempt) => errors.push(attempt),
    });
    expect(r.polls).toBe(1);
    expect(errors).toEqual([1, 2]);

    const bad = harness([new AppError('VALIDATION_FAILED', 'bad handle')]);
    await expect(
      watchInvoice({ adapter: bad.adapter, accountRef: 'a', invoiceId: 'i', sleep: bad.sleep }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(bad.sleeps).toEqual([]);
  });

  it('gives up after maxConsecutiveErrors', async () => {
    const h = harness([new AppError('UPSTREAM_UNAVAILABLE')]);
    await expect(
      watchInvoice({
        adapter: h.adapter,
        accountRef: 'a',
        invoiceId: 'i',
        sleep: h.sleep,
        maxConsecutiveErrors: 3,
      }),
    ).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
    expect(h.calls()).toBe(3);
  });

  it('returns timedOut with the last status when the deadline passes while still pending', async () => {
    const h = harness([status('pending', false)]);
    const r = await watchInvoice({
      adapter: h.adapter,
      accountRef: 'a',
      invoiceId: 'i',
      intervalMs: 10_000,
      maxIntervalMs: 10_000,
      deadline: new Date(Date.parse('2030-01-01T00:00:25Z')),
      sleep: h.sleep,
      now: h.now,
    });
    expect(r.timedOut).toBe(true);
    expect(r.status.state).toBe('pending');
    // Polls at t=0, 10s, 20s, 30s; the deadline (25 s) is checked after each poll, so the poll at 30 s
    // is the last one (one final look after the deadline is intended).
    expect(r.polls).toBe(4);
    expect(h.sleeps).toEqual([10_000, 10_000, 10_000]);
  });

  it('poke() triggers an immediate poll and stop() ends the loop', async () => {
    const h = harness([
      status('pending', false),
      status('pending', false),
      status('settled', true),
    ]);
    let release: (() => void) | undefined;
    const blockingSleep = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const w = createInvoiceWatcher({
      adapter: h.adapter,
      accountRef: 'a',
      invoiceId: 'i',
      intervalMs: 60_000,
      maxIntervalMs: 60_000,
      sleep: blockingSleep,
    });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.calls()).toBe(1);
    w.poke(); // buyer says "I paid": poll now, do not wait a minute
    await new Promise((r) => setTimeout(r, 0));
    expect(h.calls()).toBe(2);
    w.poke();
    const r = await w.done;
    expect(r.status.state).toBe('settled');
    expect(r.polls).toBe(3);
    release?.();

    const h2 = harness([status('pending', false)]);
    const w2 = createInvoiceWatcher({
      adapter: h2.adapter,
      accountRef: 'a',
      invoiceId: 'i',
      sleep: blockingSleep,
    });
    await new Promise((r) => setTimeout(r, 0));
    w2.stop();
    const r2 = await w2.done;
    expect(r2.timedOut).toBe(true);
    release?.();
  });

  it('never lets the backoff straddle expiry: final look finalLookMs before, then one poll at expiry', async () => {
    // Start 25 s before expiry with a 10 s interval: polls at -25, -15, then the clamp lands the final
    // look at -1 s (not -5 then +5) and the last poll exactly at expiry, which is terminal.
    const h = harness([
      status('pending', false),
      status('pending', false),
      status('pending', false),
      status('pending', false),
      status('expired', true),
    ]);
    h.setNow(EXP.getTime() - 25_000);
    const r = await watchInvoice({
      adapter: h.adapter,
      accountRef: 'a',
      invoiceId: 'i',
      intervalMs: 10_000,
      maxIntervalMs: 10_000,
      finalLookMs: 1_000,
      sleep: h.sleep,
      now: h.now,
    });
    expect(h.sleeps).toEqual([10_000, 10_000, 4_000, 1_000]);
    expect(h.now().getTime()).toBe(EXP.getTime());
    expect(r).toMatchObject({ polls: 5, timedOut: false });
    expect(r.status.state).toBe('expired');
  });

  it('a deposit indexed just before expiry is observed by the final look and settles', async () => {
    const h = harness([status('pending', false), status('settled', true)]);
    h.setNow(EXP.getTime() - 20_000);
    const r = await watchInvoice({
      adapter: h.adapter,
      accountRef: 'a',
      invoiceId: 'i',
      intervalMs: 30_000,
      maxIntervalMs: 30_000,
      sleep: h.sleep,
      now: h.now,
    });
    // Default finalLookMs = 1000: the 30 s backoff is cut to 19 s so the poll happens at -1 s, not +10 s.
    expect(h.sleeps).toEqual([19_000]);
    expect(h.now().getTime()).toBe(EXP.getTime() - 1_000);
    expect(r.status.state).toBe('settled');
  });

  it('rejects nonsense intervals', () => {
    expect(() =>
      createInvoiceWatcher({
        adapter: harness([]).adapter,
        accountRef: 'a',
        invoiceId: 'i',
        intervalMs: 0,
      }),
    ).toThrow(AppError);
    expect(() =>
      createInvoiceWatcher({
        adapter: harness([]).adapter,
        accountRef: 'a',
        invoiceId: 'i',
        finalLookMs: 0,
      }),
    ).toThrow(AppError);
    expect(() =>
      createInvoiceWatcher({
        adapter: harness([]).adapter,
        accountRef: 'a',
        invoiceId: 'i',
        lateGraceMs: -1,
      }),
    ).toThrow(AppError);
  });
});
