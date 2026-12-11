// @vitest-environment jsdom
// DOM state machine of the island with a mocked `window.midnight` (DApp Connector 4.1.0 shape) and an
// injected deposit executor, so no midnight-js provider graph is loaded here. The commitment check at mount
// time is real (compact-runtime pure circuit on our compiled vault).
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as Vault from '../../vendor/hushh-sdk/src/contracts/vault.js';
import { deriveKeys } from '../../vendor/hushh-sdk/src/keys.js';
import { bytesToHex, fieldToHex } from '../../src/common/encoding.js';
import { HUSHH_TESTNET_LABEL } from '../../src/common/pay-instructions.js';
import { errorText, mountHushhPay } from '../../src/island/mount.js';
import type { DepositExecution, DepositExecutor } from '../../src/island/pay.js';
import type { IslandState } from '../../src/island/state.js';
import { HUSHH_PRIVACY_STATEMENT, ISLAND_TEXT, PAY_STEP_LABELS } from '../../src/island/text.js';

const merchant = deriveKeys(new Uint8Array(32).fill(7));
const RHO = 0x0123_4567_89ab_cdef_0123_4567_89ab_cdef_0123_4567_89ab_cdef_0123_4567_89ab_cdn;
const AMOUNT = 5_000_000n;
const COMMITMENT = Vault.pureCircuits.note_commitment(merchant.tipPk, RHO);
const NOW = () => new Date('2030-01-01T00:00:00Z');

const wire = (over: Record<string, string> = {}) => ({
  version: 'hushh-pay-v1',
  networkId: 'undeployed',
  vaultAddress: 'a'.repeat(64),
  registryAddress: 'b'.repeat(64),
  commitmentHex: fieldToHex(COMMITMENT),
  rhoHex: fieldToHex(RHO),
  amountBaseUnits: AMOUNT.toString(),
  asset: 'NIGHT',
  decimals: '6',
  merchantTipPk: fieldToHex(merchant.tipPk),
  merchantBoxPkHex: bytesToHex(merchant.boxPublicKey),
  merchantName: 'shop.night',
  expiresAt: '2030-01-01T00:30:00.000Z',
  label: HUSHH_TESTNET_LABEL,
  ...over,
});

interface FakeConnectedApi {
  getConfiguration: ReturnType<typeof vi.fn>;
  getUnshieldedAddress: ReturnType<typeof vi.fn>;
}

function fakeWallet(opts: { name?: string; networkId?: string; rejectConnect?: boolean } = {}) {
  const connectedApi: FakeConnectedApi = {
    getConfiguration: vi.fn(async () => ({
      networkId: opts.networkId ?? 'undeployed',
      indexerUri: 'http://localhost:8088/api/v4/graphql',
      indexerWsUri: 'ws://localhost:8088/api/v4/graphql/ws',
      substrateNodeUri: '',
    })),
    getUnshieldedAddress: vi.fn(async () => ({ unshieldedAddress: 'mn_addr_undeployed1buyer' })),
  };
  const connect = vi.fn((_networkId: string) =>
    opts.rejectConnect
      ? Promise.reject(new Error('User rejected the connection'))
      : Promise.resolve(connectedApi),
  );
  return {
    initial: {
      rdns: 'io.lace.wallet',
      name: opts.name ?? 'Lace',
      icon: '',
      apiVersion: '4.1.0',
      connect,
    },
    connect,
    connectedApi,
  };
}

function setMidnight(entries: Record<string, unknown> | undefined): void {
  (globalThis as { midnight?: unknown }).midnight = entries;
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function mount(
  instructions: unknown,
  extra: {
    executor?: DepositExecutor;
    onPaid?: (r: { txId: string }) => void;
    onError?: (m: string) => void;
  } = {},
) {
  const el = document.createElement('div');
  document.body.append(el);
  const states: IslandState[] = [];
  const unmount = mountHushhPay(
    el,
    {
      instructions: instructions as never,
      zkAssetsBase: '/hushh/zk',
      onStateChange: (s) => states.push(s),
      onPaid: extra.onPaid,
      onError: extra.onError,
    },
    { now: NOW, executor: extra.executor, origin: 'http://localhost:3000' },
  );
  const q = <T extends Element = HTMLElement>(testId: string) =>
    el.querySelector<T>(`[data-testid="${testId}"]`);
  return { el, unmount, states, q, last: () => states[states.length - 1] };
}

afterEach(() => {
  setMidnight(undefined);
  document.body.replaceChildren();
});

describe('mountHushhPay', () => {
  it('always shows the testnet badge, the amount and the privacy statement', () => {
    setMidnight(undefined);
    const m = mount(wire());
    expect(m.q('hushh-pay-badge')?.textContent).toBe(HUSHH_TESTNET_LABEL);
    expect(m.q('hushh-pay-amount')?.textContent).toContain('5.000000 NIGHT');
    expect(m.q('hushh-pay-amount')?.textContent).toContain('shop.night');
    expect(m.q('hushh-pay-verified')?.textContent).toBe(ISLAND_TEXT.verified);
    const privacy = m.q('hushh-pay-privacy')?.textContent ?? '';
    for (const line of [
      ...HUSHH_PRIVACY_STATEMENT.isPrivate,
      ...HUSHH_PRIVACY_STATEMENT.isPublic,
    ]) {
      expect(privacy).toContain(line);
    }
    expect(privacy).toContain('no monetary value');
    m.unmount();
    expect(m.el.childNodes.length).toBe(0);
  });

  it('says "No Midnight wallet detected" when nothing is injected, and lists wallets after a rescan', () => {
    setMidnight(undefined);
    const m = mount(wire());
    expect(m.last()?.phase).toBe('no-wallet');
    expect(m.q('hushh-pay-no-wallet')?.textContent).toMatch(/^No Midnight wallet detected/);
    expect(m.q('hushh-pay-no-wallet')?.textContent).toContain('Lace or 1AM');

    setMidnight({ 'uuid-1': fakeWallet().initial });
    m.q('hushh-pay-rescan')?.click();
    expect(m.last()?.phase).toBe('ready');
    const buttons = m.el.querySelectorAll('[data-testid="hushh-pay-connect"]');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe('Connect Lace (io.lace.wallet)');
  });

  it('accepts a JSON string as well as the wire object', () => {
    const m = mount(JSON.stringify(wire()));
    expect(m.last()?.phase).toBe('no-wallet');
    expect(m.q('hushh-pay-error')).toBeNull();
  });

  it('calls connect(networkId) synchronously in the click handler, then checks the network and shows the address', async () => {
    const w = fakeWallet();
    setMidnight({ 'uuid-1': w.initial });
    const m = mount(wire());
    const button = m.el.querySelector<HTMLButtonElement>('[data-testid="hushh-pay-connect"]');
    button?.click();
    expect(w.connect).toHaveBeenCalledTimes(1);
    expect(w.connect).toHaveBeenCalledWith('undeployed');
    expect(m.last()?.phase).toBe('connecting');
    expect(m.q('hushh-pay-status')?.textContent).toBe(ISLAND_TEXT.connecting);
    await flush();
    expect(m.last()?.phase).toBe('connected');
    expect(m.q('hushh-pay-connected')?.textContent).toBe('Connected to Lace on undeployed');
    expect(m.el.textContent).toContain('mn_addr_undeployed1buyer');
    const pay = m.q<HTMLButtonElement>('hushh-pay-pay');
    expect(pay?.disabled).toBe(false);
    expect(pay?.textContent).toBe('Pay 5.000000 NIGHT to shop.night');
  });

  it('refuses a wallet on another network (and never mainnet)', async () => {
    const onError = vi.fn();
    const w = fakeWallet({ networkId: 'preprod' });
    setMidnight({ 'uuid-1': w.initial });
    const m = mount(wire(), { onError });
    m.q('hushh-pay-connect')?.click();
    await flush();
    expect(m.last()?.phase).toBe('error');
    expect(m.q('hushh-pay-error')?.textContent).toMatch(/does not match the invoice network/);
    expect(onError).toHaveBeenCalledTimes(1);

    const mainnet = fakeWallet({ networkId: 'mainnet' });
    setMidnight({ 'uuid-2': mainnet.initial });
    m.q('hushh-pay-retry')?.click();
    expect(m.last()?.phase).toBe('ready');
    m.q('hushh-pay-rescan')?.click();
    m.q('hushh-pay-connect')?.click();
    await flush();
    expect(m.last()?.phase).toBe('error');
    expect(m.q('hushh-pay-error')?.textContent).toMatch(/testnet only; mainnet is refused/);
  });

  it('reports a rejected connection and lets the buyer retry', async () => {
    const w = fakeWallet({ rejectConnect: true });
    setMidnight({ 'uuid-1': w.initial });
    const m = mount(wire());
    m.q('hushh-pay-connect')?.click();
    await flush();
    expect(m.last()?.phase).toBe('error');
    expect(m.q('hushh-pay-error')?.textContent).toContain('User rejected the connection');
    m.q('hushh-pay-retry')?.click();
    expect(m.last()?.phase).toBe('ready');
    expect(m.q('hushh-pay-connect')).not.toBeNull();
  });

  it('runs the deposit through the executor, shows the steps and the tx id', async () => {
    const w = fakeWallet();
    setMidnight({ 'uuid-1': w.initial });
    let seen: DepositExecution | undefined;
    let release: () => void = () => undefined;
    const executor: DepositExecutor = async (x) => {
      seen = x;
      x.onStep('proving');
      await new Promise<void>((r) => (release = r));
      x.onStep('wallet');
      x.onStep('submitting');
      return { txId: 'deadbeef' };
    };
    const onPaid = vi.fn();
    const m = mount(wire(), { executor, onPaid });
    m.q('hushh-pay-connect')?.click();
    await flush();
    m.q('hushh-pay-pay')?.click();
    await flush();
    expect(m.last()?.phase).toBe('paying');
    expect(m.last()?.step).toBe('proving');
    const current = m.el.querySelector('[data-testid="hushh-pay-steps"] li[aria-current="step"]');
    expect(current?.textContent).toContain(PAY_STEP_LABELS.proving);
    expect(
      m.el.querySelectorAll('[data-testid="hushh-pay-steps"] li[data-done="true"]'),
    ).toHaveLength(1);

    expect(seen?.api).toBe(w.connectedApi);
    expect(seen?.instructions.commitment).toBe(COMMITMENT);
    expect(seen?.instructions.rho).toBe(RHO);
    expect(seen?.zkAssetsBase).toBe('/hushh/zk');
    expect(seen?.origin).toBe('http://localhost:3000');
    expect(seen?.proofBackend).toEqual({ kind: 'wallet' });

    release();
    await flush();
    expect(m.last()?.phase).toBe('paid');
    expect(m.q('hushh-pay-txid')?.textContent).toBe('deadbeef');
    expect(onPaid).toHaveBeenCalledWith({ txId: 'deadbeef' });
  });

  it('passes the local proof server choice to the executor and validates its URL', async () => {
    const w = fakeWallet();
    setMidnight({ 'uuid-1': w.initial });
    const executor = vi.fn(async (_x: DepositExecution) => ({ txId: 'tx1' }));
    const m = mount(wire(), { executor });
    m.q('hushh-pay-connect')?.click();
    await flush();

    m.q<HTMLInputElement>('hushh-pay-prover-proof-server')?.dispatchEvent(new Event('change'));
    const url = m.q<HTMLInputElement>('hushh-pay-proof-server-url');
    expect(url?.value).toBe('http://localhost:6300');
    if (url) {
      url.value = 'not a url';
      url.dispatchEvent(new Event('input'));
    }
    m.q('hushh-pay-pay')?.click();
    await flush();
    expect(m.last()?.phase).toBe('error');
    expect(m.q('hushh-pay-error')?.textContent).toMatch(/http\(s\) URL/);
    expect(executor).not.toHaveBeenCalled();

    m.q('hushh-pay-retry')?.click();
    const url2 = m.q<HTMLInputElement>('hushh-pay-proof-server-url');
    if (url2) {
      url2.value = 'http://127.0.0.1:6300';
      url2.dispatchEvent(new Event('input'));
    }
    m.q('hushh-pay-pay')?.click();
    await flush();
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor.mock.calls[0]?.[0].proofBackend).toEqual({
      kind: 'proof-server',
      url: 'http://127.0.0.1:6300',
    });
    expect(m.last()?.phase).toBe('paid');
  });

  it('shows executor failures as text and allows a retry', async () => {
    const w = fakeWallet();
    setMidnight({ 'uuid-1': w.initial });
    const onError = vi.fn();
    const executor: DepositExecutor = async () => {
      throw new Error('proof server unreachable', {
        cause: new Error('fetch failed: http://user:secret@localhost:6300/?project_id=abc123'),
      });
    };
    const m = mount(wire(), { executor, onError });
    m.q('hushh-pay-connect')?.click();
    await flush();
    m.q('hushh-pay-pay')?.click();
    await flush();
    expect(m.last()?.phase).toBe('error');
    const text = m.q('hushh-pay-error')?.textContent ?? '';
    expect(text).toContain('proof server unreachable');
    expect(text).toContain('fetch failed');
    expect(text).not.toContain('abc123');
    expect(text).not.toContain('secret');
    expect(onError).toHaveBeenCalledTimes(1);
    m.q('hushh-pay-retry')?.click();
    expect(m.last()?.phase).toBe('connected');
  });

  it('rejects invalid instructions before touching any wallet', () => {
    const w = fakeWallet();
    setMidnight({ 'uuid-1': w.initial });
    const onError = vi.fn();
    const m = mount(wire({ networkId: 'mainnet' }), { onError });
    expect(m.last()?.phase).toBe('invalid');
    expect(m.q('hushh-pay-error')?.textContent).toMatch(/^Invalid pay instructions: /);
    expect(m.q('hushh-pay-error')?.textContent).toContain('mainnet');
    expect(m.q('hushh-pay-connect')).toBeNull();
    expect(w.connect).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('rejects a tampered commitment (WASM pure-circuit check) and an expired invoice', () => {
    const tampered = mount(wire({ commitmentHex: fieldToHex(COMMITMENT ^ 1n) }));
    expect(tampered.last()?.phase).toBe('invalid');
    expect(tampered.q('hushh-pay-error')?.textContent).toContain('commitment does not match');

    const expired = mount(wire({ expiresAt: '2029-12-31T23:59:59.000Z' }));
    expect(expired.last()?.phase).toBe('invalid');
    expect(expired.q('hushh-pay-error')?.textContent).toContain('expired');
  });

  it('ignores late results after unmount', async () => {
    const w = fakeWallet();
    setMidnight({ 'uuid-1': w.initial });
    let release: () => void = () => undefined;
    const executor: DepositExecutor = async () => {
      await new Promise<void>((r) => (release = r));
      return { txId: 'late' };
    };
    const onPaid = vi.fn();
    const m = mount(wire(), { executor, onPaid });
    m.q('hushh-pay-connect')?.click();
    await flush();
    m.q('hushh-pay-pay')?.click();
    await flush();
    m.unmount();
    release();
    await flush();
    expect(onPaid).not.toHaveBeenCalled();
    expect(m.el.childNodes.length).toBe(0);
  });
});

describe('errorText', () => {
  it('joins the cause chain and redacts credentials', () => {
    const e = new Error('outer', { cause: new Error('inner https://x:y@host/?project_id=zzz') });
    expect(errorText(e)).toBe('outer | inner https://***@host/?project_id=***');
    expect(errorText('plain')).toBe('plain');
  });
});
