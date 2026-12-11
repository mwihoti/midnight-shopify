import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PROOF_SERVER_URL,
  canPay,
  initialState,
  reduce,
  type IslandEvent,
  type IslandState,
} from '../../src/island/state.js';
import type { DiscoveredWallet } from '../../src/island/wallets.js';

const wallet = (name: string): DiscoveredWallet => ({
  key: name.toLowerCase(),
  rdns: `io.${name.toLowerCase()}`,
  name,
  icon: '',
  apiVersion: '4.1.0',
  api: { rdns: '', name, icon: '', apiVersion: '4.1.0', connect: async () => ({}) as never },
});

const connected = {
  name: 'Lace',
  rdns: 'io.lace.wallet',
  networkId: 'undeployed',
  address: 'mn_addr_undeployed1xyz',
};

function run(events: IslandEvent[], from: IslandState = initialState()): IslandState {
  return events.reduce(reduce, from);
}

describe('island state machine', () => {
  it('starts without wallets, wallet prover and the default proof server url', () => {
    const s = initialState();
    expect(s.phase).toBe('no-wallet');
    expect(s.prover).toBe('wallet');
    expect(s.proofServerUrl).toBe(DEFAULT_PROOF_SERVER_URL);
    expect(s.verified).toBe(false);
    expect(initialState('http://127.0.0.1:6300').proofServerUrl).toBe('http://127.0.0.1:6300');
  });

  it('is terminal once the instructions are invalid', () => {
    const s = run([{ type: 'invalid', reason: 'bad rho' }]);
    expect(s.phase).toBe('invalid');
    expect(s.error).toBe('bad rho');
    expect(run([{ type: 'wallets', wallets: [wallet('Lace')] }], s).phase).toBe('invalid');
    expect(run([{ type: 'retry' }], s).phase).toBe('invalid');
    expect(canPay(s)).toBe(false);
  });

  it('moves between no-wallet and ready as wallets appear and disappear', () => {
    const one = run([{ type: 'wallets', wallets: [wallet('Lace')] }]);
    expect(one.phase).toBe('ready');
    const none = run([{ type: 'wallets', wallets: [] }], one);
    expect(none.phase).toBe('no-wallet');
  });

  it('happy path: connect -> pay -> steps -> paid, and pay needs the verified flag', () => {
    const ready = run([{ type: 'verified' }, { type: 'wallets', wallets: [wallet('Lace')] }]);
    const connecting = reduce(ready, { type: 'connect-start' });
    expect(connecting.phase).toBe('connecting');
    const c = reduce(connecting, { type: 'connected', wallet: connected });
    expect(c.phase).toBe('connected');
    expect(c.wallet).toEqual(connected);
    expect(canPay(c)).toBe(true);
    expect(canPay({ ...c, verified: false })).toBe(false);

    const paying = reduce(c, { type: 'pay-start' });
    expect(paying.phase).toBe('paying');
    expect(paying.step).toBe('sealing');
    const proving = reduce(paying, { type: 'step', step: 'proving' });
    expect(proving.step).toBe('proving');
    const paid = reduce(proving, { type: 'paid', txId: 'abc' });
    expect(paid.phase).toBe('paid');
    expect(paid.txId).toBe('abc');
    expect(paid.step).toBeUndefined();
    // Nothing moves a paid island back.
    expect(reduce(paid, { type: 'fail', error: 'late' }).phase).toBe('paid');
    expect(reduce(paid, { type: 'pay-start' }).phase).toBe('paid');
  });

  it('ignores out-of-order events', () => {
    const ready = run([{ type: 'wallets', wallets: [wallet('Lace')] }]);
    expect(reduce(ready, { type: 'connected', wallet: connected }).phase).toBe('ready');
    expect(reduce(ready, { type: 'pay-start' }).phase).toBe('ready');
    expect(reduce(ready, { type: 'step', step: 'proving' }).step).toBeUndefined();
    expect(reduce(ready, { type: 'paid', txId: 'x' }).phase).toBe('ready');
    expect(reduce(initialState(), { type: 'connect-start' }).phase).toBe('no-wallet');
  });

  it('errors are recoverable: retry returns to connected, ready or no-wallet', () => {
    const base = run([{ type: 'verified' }, { type: 'wallets', wallets: [wallet('Lace')] }]);
    const c = run([{ type: 'connect-start' }, { type: 'connected', wallet: connected }], base);
    const failedPay = run([{ type: 'pay-start' }, { type: 'fail', error: 'proof server down' }], c);
    expect(failedPay.phase).toBe('error');
    expect(failedPay.error).toBe('proof server down');
    expect(reduce(failedPay, { type: 'retry' })).toMatchObject({
      phase: 'connected',
      error: undefined,
      step: undefined,
    });

    const failedConnect = run(
      [{ type: 'connect-start' }, { type: 'fail', error: 'rejected' }],
      base,
    );
    expect(reduce(failedConnect, { type: 'retry' }).phase).toBe('ready');
    // A failed connect may be retried directly with another connect click.
    expect(reduce(failedConnect, { type: 'connect-start' }).phase).toBe('connecting');

    const failedNoWallet = reduce(initialState(), { type: 'fail', error: 'boom' });
    expect(reduce(failedNoWallet, { type: 'retry' }).phase).toBe('no-wallet');
  });

  it('keeps the prover choice and proof server url across phases', () => {
    const s = run([
      { type: 'wallets', wallets: [wallet('Lace')] },
      { type: 'prover', prover: 'proof-server' },
      { type: 'proof-server-url', url: 'http://localhost:6301' },
      { type: 'connect-start' },
    ]);
    expect(s.prover).toBe('proof-server');
    expect(s.proofServerUrl).toBe('http://localhost:6301');
    expect(s.phase).toBe('connecting');
  });

  it('a wallet rescan while connected only refreshes the list', () => {
    const c = run([
      { type: 'wallets', wallets: [wallet('Lace')] },
      { type: 'connect-start' },
      { type: 'connected', wallet: connected },
      { type: 'wallets', wallets: [] },
    ]);
    expect(c.phase).toBe('connected');
    expect(c.wallets).toEqual([]);
  });
});
