// "Pay with Hushh" island: plain-DOM rendering of the state machine in state.ts. No framework, so the bundle
// apps/web loads at runtime stays as small as the Midnight WASM allows. Everything the buyer sees is built
// with textContent (never innerHTML from data), and every surface carries the honest testnet label and the
// privacy statement.
import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';
import { AppError, isAppError } from '@veilcommerce/shared';

import * as Vault from '../../vendor/hushh-sdk/src/contracts/vault.js';
import { assertNetworkAllowed, parsePayInstructions } from '../client/deposit.js';
import type { HushhPayInstructions, HushhPayInstructionsWire } from '../common/pay-instructions.js';
import type { DepositExecution, DepositExecutor } from './pay.js';
import type { IndexerEndpoints } from './providers.js';
import { validProofServerUrl } from './providers.js';
import {
  DEFAULT_PROOF_SERVER_URL,
  canPay,
  initialState,
  reduce,
  type IslandEvent,
  type IslandState,
} from './state.js';
import {
  HUSHH_PRIVACY_STATEMENT,
  HUSHH_TESTNET_LABEL,
  ISLAND_TEXT,
  PAY_STEPS,
  PAY_STEP_LABELS,
  formatNight,
} from './text.js';
import { discoverWallets, type DiscoveredWallet } from './wallets.js';

/** Instructions as the checkout API returned them (object or JSON string) or already parsed. */
export type PayInstructionsInput = HushhPayInstructions | HushhPayInstructionsWire | string;

export interface MountHushhPayProps {
  readonly instructions: PayInstructionsInput;
  /** Public base of the zk assets, e.g. `/hushh/zk` (apps/web serves `public/hushh/zk/hushh_vault/...`). */
  readonly zkAssetsBase: string;
  /** Override the indexer the wallet reports (localnet: the wallet may know no indexer). */
  readonly indexer?: IndexerEndpoints | undefined;
  /** Pre-filled proof server URL for the fallback prover (default http://localhost:6300, Lace's setting). */
  readonly proofServerUrl?: string | undefined;
  readonly onPaid?: ((receipt: { txId: string }) => void) | undefined;
  readonly onError?: ((message: string) => void) | undefined;
  /** Observe every state transition (used by the host and by tests). */
  readonly onStateChange?: ((state: IslandState) => void) | undefined;
}

/** Seams for tests: swap the heavy deposit executor, wallet discovery and the clock. */
export interface MountHushhPayInternals {
  readonly executor?: DepositExecutor | undefined;
  readonly discover?: (() => DiscoveredWallet[]) | undefined;
  readonly now?: (() => Date) | undefined;
  readonly origin?: string | undefined;
}

const defaultExecutor: DepositExecutor = (execution) =>
  import('./pay.js').then((m) => m.executeDeposit(execution));

function isParsed(input: PayInstructionsInput): input is HushhPayInstructions {
  return typeof input === 'object' && typeof (input as { rho?: unknown }).rho === 'bigint';
}

/** Human-readable error text with the cause chain; never echoes URLs with credentials. */
export function errorText(e: unknown): string {
  const parts: string[] = [];
  let cur: unknown = e;
  for (let i = 0; cur !== undefined && cur !== null && i < 6; i++) {
    if (isAppError(cur)) {
      // Validation errors carry their field-level issues in `details.issues` (see parsePayInstructions).
      const issues = cur.details?.['issues'];
      const detail =
        Array.isArray(issues) && issues.every((x) => typeof x === 'string')
          ? `: ${issues.join('; ')}`
          : '';
      parts.push(`${cur.message} (${cur.code})${detail}`);
    } else if (cur instanceof Error) parts.push(cur.message);
    else parts.push(String(cur));
    cur = cur instanceof Error ? cur.cause : undefined;
  }
  return parts
    .join(' | ')
    .replace(/project_id=[^&\s'"]+/gi, 'project_id=***')
    .replace(/(https?|wss?):\/\/[^\s'"]*@/gi, '$1://***@');
}

type Attrs = Record<string, string | boolean | ((ev: Event) => void) | undefined>;

function h<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Attrs = {},
  children: ReadonlyArray<Node | string | undefined> = [],
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) {
      el.setAttribute(key, '');
    } else {
      el.setAttribute(key, value);
    }
  }
  for (const child of children) {
    if (child === undefined) continue;
    el.append(typeof child === 'string' ? doc.createTextNode(child) : child);
  }
  return el;
}

const STYLE = `
.hushh-pay{font:14px/1.45 system-ui,sans-serif;max-width:36rem;border:1px solid #c9c9c9;border-radius:12px;padding:16px;display:grid;gap:12px;background:#fff;color:#111}
.hushh-pay *{box-sizing:border-box}
.hushh-pay h2,.hushh-pay h3{margin:0}
.hushh-pay h2{font-size:18px}
.hushh-pay h3{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:#555}
.hushh-pay-badge{display:inline-block;border:2px dashed #b45309;color:#7c2d12;background:#fef3c7;border-radius:999px;padding:2px 10px;font-weight:600;font-size:12px}
.hushh-pay-amount{font-size:22px;font-weight:700}
.hushh-pay-muted{color:#555;font-size:12px}
.hushh-pay-privacy{border:1px solid #e5e5e5;border-radius:8px;padding:10px;display:grid;gap:6px}
.hushh-pay ul{margin:0;padding-left:18px}
.hushh-pay button{font:inherit;border-radius:8px;border:1px solid #333;background:#111;color:#fff;padding:8px 14px;cursor:pointer}
.hushh-pay button[disabled]{opacity:.5;cursor:not-allowed}
.hushh-pay button.secondary{background:#fff;color:#111}
.hushh-pay-wallets{display:grid;gap:6px}
.hushh-pay-steps{list-style:none;padding:0;display:grid;gap:4px}
.hushh-pay-steps li[aria-current=step]{font-weight:700}
.hushh-pay-steps li[data-done=true]{color:#15803d}
.hushh-pay-error{border:1px solid #b91c1c;background:#fef2f2;color:#7f1d1d;border-radius:8px;padding:8px;white-space:pre-wrap;word-break:break-word}
.hushh-pay-ok{border:1px solid #15803d;background:#f0fdf4;color:#14532d;border-radius:8px;padding:8px;word-break:break-all}
.hushh-pay input[type=url]{font:inherit;width:100%;padding:6px 8px;border:1px solid #999;border-radius:6px}
`;

/**
 * Mount the island into `el`. Returns an unmount function. Synchronous: pay instructions are validated (and
 * the commitment recomputed with the compiled vault's pure circuit) before the first paint.
 */
export function mountHushhPay(
  el: HTMLElement,
  props: MountHushhPayProps,
  internals: MountHushhPayInternals = {},
): () => void {
  const doc = el.ownerDocument;
  const now = internals.now ?? (() => new Date());
  const discover = internals.discover ?? (() => discoverWallets(globalThis));
  const executor = internals.executor ?? defaultExecutor;
  const origin = internals.origin ?? doc.defaultView?.location.origin ?? '';

  let state = initialState(props.proofServerUrl ?? DEFAULT_PROOF_SERVER_URL);
  let disposed = false;
  let connectedApi: ConnectedAPI | undefined;
  let ins: HushhPayInstructions | undefined;

  const dispatch = (event: IslandEvent, rerender = true): void => {
    if (disposed) return;
    state = reduce(state, event);
    props.onStateChange?.(state);
    if (rerender) render();
  };

  const fail = (e: unknown): void => {
    const message = errorText(e);
    dispatch({ type: 'fail', error: message });
    props.onError?.(message);
  };

  // ── Actions ─────────────────────────────────────────────────────────────────────────────────────────

  function onConnect(wallet: DiscoveredWallet): void {
    if (!ins) return;
    // connect() MUST be called synchronously inside the click handler (wallet popup rules).
    let pending: Promise<ConnectedAPI>;
    try {
      pending = wallet.api.connect(ins.networkId);
    } catch (e) {
      fail(e);
      return;
    }
    dispatch({ type: 'connect-start' });
    const expectedNetwork = ins.networkId;
    void pending
      .then(async (api) => {
        const cfg = await api.getConfiguration();
        assertNetworkAllowed(cfg.networkId, expectedNetwork);
        const { unshieldedAddress } = await api.getUnshieldedAddress();
        if (disposed) return;
        connectedApi = api;
        dispatch({
          type: 'connected',
          wallet: {
            name: wallet.name,
            rdns: wallet.rdns,
            networkId: cfg.networkId.trim().toLowerCase(),
            address: unshieldedAddress,
          },
        });
      })
      .catch((e: unknown) => {
        connectedApi = undefined;
        fail(e);
      });
  }

  async function onPay(): Promise<void> {
    if (!ins || !connectedApi || !canPay(state)) return;
    const proofBackend: DepositExecution['proofBackend'] =
      state.prover === 'proof-server'
        ? { kind: 'proof-server', url: state.proofServerUrl }
        : { kind: 'wallet' };
    if (proofBackend.kind === 'proof-server' && !validProofServerUrl(proofBackend.url)) {
      fail(new Error('The proof server URL must be an http(s) URL.'));
      return;
    }
    if (now().getTime() >= ins.expiresAt.getTime()) {
      fail(new AppError('GONE', ISLAND_TEXT.expired));
      return;
    }
    dispatch({ type: 'pay-start' });
    try {
      const receipt = await executor({
        api: connectedApi,
        instructions: ins,
        zkAssetsBase: props.zkAssetsBase,
        origin,
        indexer: props.indexer,
        proofBackend,
        onStep: (step) => dispatch({ type: 'step', step }),
      });
      if (disposed) return;
      dispatch({ type: 'paid', txId: receipt.txId });
      props.onPaid?.({ txId: receipt.txId });
    } catch (e) {
      if (disposed) return;
      fail(e);
    }
  }

  // ── View ────────────────────────────────────────────────────────────────────────────────────────────

  function header(): HTMLElement {
    return h(doc, 'header', { style: 'display:grid;gap:6px' }, [
      h(doc, 'span', { class: 'hushh-pay-badge', 'data-testid': 'hushh-pay-badge' }, [
        HUSHH_TESTNET_LABEL,
      ]),
      h(doc, 'h2', {}, [ISLAND_TEXT.title]),
      h(doc, 'p', { class: 'hushh-pay-muted' }, [ISLAND_TEXT.subtitle]),
    ]);
  }

  function amountBlock(i: HushhPayInstructions): HTMLElement {
    return h(doc, 'section', { 'data-testid': 'hushh-pay-amount' }, [
      h(doc, 'div', { class: 'hushh-pay-amount' }, [`${formatNight(i.amountBaseUnits)} NIGHT`]),
      h(doc, 'div', {}, [ISLAND_TEXT.payTo(i.merchantName)]),
      h(doc, 'div', { class: 'hushh-pay-muted' }, [
        ISLAND_TEXT.expires(i.expiresAt.toISOString()),
        ` · network ${i.networkId}`,
      ]),
      h(doc, 'div', { class: 'hushh-pay-muted', 'data-testid': 'hushh-pay-verified' }, [
        state.verified ? ISLAND_TEXT.verified : ISLAND_TEXT.verifying,
      ]),
    ]);
  }

  function privacy(): HTMLElement {
    const list = (items: readonly string[]) =>
      h(
        doc,
        'ul',
        {},
        items.map((t) => h(doc, 'li', {}, [t])),
      );
    return h(doc, 'section', { class: 'hushh-pay-privacy', 'data-testid': 'hushh-pay-privacy' }, [
      h(doc, 'h3', {}, [HUSHH_PRIVACY_STATEMENT.heading]),
      h(doc, 'strong', {}, ['Private']),
      list(HUSHH_PRIVACY_STATEMENT.isPrivate),
      h(doc, 'strong', {}, ['Public']),
      list(HUSHH_PRIVACY_STATEMENT.isPublic),
      h(doc, 'p', { class: 'hushh-pay-muted' }, [HUSHH_PRIVACY_STATEMENT.footnote]),
    ]);
  }

  function walletList(): HTMLElement {
    const wrap = h(doc, 'section', {
      class: 'hushh-pay-wallets',
      'data-testid': 'hushh-pay-wallets',
    });
    if (state.wallets.length === 0) {
      wrap.append(h(doc, 'p', { 'data-testid': 'hushh-pay-no-wallet' }, [ISLAND_TEXT.noWallet]));
    } else {
      for (const w of state.wallets) {
        wrap.append(
          h(
            doc,
            'button',
            {
              type: 'button',
              'data-testid': 'hushh-pay-connect',
              'data-rdns': w.rdns,
              onClick: () => onConnect(w),
            },
            [ISLAND_TEXT.connect(w.name), w.rdns ? ` (${w.rdns})` : undefined],
          ),
        );
      }
    }
    wrap.append(
      h(
        doc,
        'button',
        {
          type: 'button',
          class: 'secondary',
          'data-testid': 'hushh-pay-rescan',
          onClick: () => dispatch({ type: 'wallets', wallets: discover() }),
        },
        [ISLAND_TEXT.rescan],
      ),
    );
    return wrap;
  }

  function proverChoice(): HTMLElement {
    const radio = (value: 'wallet' | 'proof-server', label: string) =>
      h(doc, 'label', { style: 'display:flex;gap:6px;align-items:center' }, [
        h(doc, 'input', {
          type: 'radio',
          name: 'hushh-pay-prover',
          value,
          checked: state.prover === value,
          'data-testid': `hushh-pay-prover-${value}`,
          onChange: () => dispatch({ type: 'prover', prover: value }),
        }),
        label,
      ]);
    const children: Array<Node | undefined> = [
      h(doc, 'h3', {}, [ISLAND_TEXT.proverHeading]),
      radio('wallet', ISLAND_TEXT.proverWallet),
      radio('proof-server', ISLAND_TEXT.proverLocal),
    ];
    if (state.prover === 'proof-server') {
      children.push(
        h(doc, 'label', { style: 'display:grid;gap:4px' }, [
          h(doc, 'span', { class: 'hushh-pay-muted' }, [ISLAND_TEXT.proverUrlLabel]),
          h(doc, 'input', {
            type: 'url',
            value: state.proofServerUrl,
            'data-testid': 'hushh-pay-proof-server-url',
            onInput: (ev) =>
              dispatch(
                { type: 'proof-server-url', url: (ev.target as HTMLInputElement).value },
                false,
              ),
          }),
        ]),
      );
    }
    return h(doc, 'section', { style: 'display:grid;gap:6px' }, children);
  }

  function connectedBlock(i: HushhPayInstructions): HTMLElement {
    const w = state.wallet;
    return h(doc, 'section', { style: 'display:grid;gap:8px' }, [
      h(doc, 'p', { 'data-testid': 'hushh-pay-connected' }, [
        w ? ISLAND_TEXT.connected(w.name, w.networkId) : '',
      ]),
      w ? h(doc, 'p', { class: 'hushh-pay-muted' }, [w.address]) : undefined,
      proverChoice(),
      h(
        doc,
        'button',
        {
          type: 'button',
          'data-testid': 'hushh-pay-pay',
          disabled: !canPay(state),
          onClick: () => void onPay(),
        },
        [ISLAND_TEXT.pay(formatNight(i.amountBaseUnits), i.merchantName)],
      ),
    ]);
  }

  function steps(): HTMLElement {
    const current = state.step ? PAY_STEPS.indexOf(state.step) : -1;
    return h(
      doc,
      'ol',
      { class: 'hushh-pay-steps', 'data-testid': 'hushh-pay-steps' },
      PAY_STEPS.map((s, idx) =>
        h(
          doc,
          'li',
          {
            'aria-current': idx === current ? 'step' : undefined,
            'data-done': idx < current ? 'true' : undefined,
            'data-step': s,
          },
          [`${ISLAND_TEXT.stepPrefix} ${idx + 1}: ${PAY_STEP_LABELS[s]}`],
        ),
      ),
    );
  }

  function body(): HTMLElement | undefined {
    if (state.phase === 'invalid') {
      return h(
        doc,
        'div',
        { class: 'hushh-pay-error', role: 'alert', 'data-testid': 'hushh-pay-error' },
        [ISLAND_TEXT.invalid(state.error ?? '')],
      );
    }
    if (!ins) return undefined;
    switch (state.phase) {
      case 'no-wallet':
      case 'ready':
        return walletList();
      case 'connecting':
        return h(doc, 'p', { 'data-testid': 'hushh-pay-status' }, [ISLAND_TEXT.connecting]);
      case 'connected':
        return connectedBlock(ins);
      case 'paying':
        return steps();
      case 'paid':
        return h(doc, 'div', { class: 'hushh-pay-ok', 'data-testid': 'hushh-pay-paid' }, [
          h(doc, 'p', {}, [ISLAND_TEXT.paid]),
          h(doc, 'p', {}, [
            `${ISLAND_TEXT.txId}: `,
            h(doc, 'code', { 'data-testid': 'hushh-pay-txid' }, [state.txId ?? '']),
          ]),
        ]);
      case 'error':
        return h(doc, 'div', { style: 'display:grid;gap:8px' }, [
          h(
            doc,
            'div',
            { class: 'hushh-pay-error', role: 'alert', 'data-testid': 'hushh-pay-error' },
            [state.error ?? 'Unknown error'],
          ),
          h(
            doc,
            'button',
            {
              type: 'button',
              class: 'secondary',
              'data-testid': 'hushh-pay-retry',
              onClick: () => dispatch({ type: 'retry' }),
            },
            [ISLAND_TEXT.retry],
          ),
        ]);
      default: {
        const never: never = state.phase;
        return never;
      }
    }
  }

  function render(): void {
    if (disposed) return;
    el.replaceChildren();
    const style = doc.createElement('style');
    style.textContent = STYLE;
    const root = h(
      doc,
      'div',
      { class: 'hushh-pay', 'data-testid': 'hushh-pay', 'data-phase': state.phase },
      [header(), ins ? amountBlock(ins) : undefined, body(), privacy()],
    );
    el.append(style, root);
  }

  // ── Mount ────────────────────────────────────────────────────────────────────────────────────────────

  try {
    ins = isParsed(props.instructions)
      ? props.instructions
      : parsePayInstructions(props.instructions);
    if (now().getTime() >= ins.expiresAt.getTime()) {
      throw new AppError('GONE', ISLAND_TEXT.expired);
    }
    // Recompute the commitment with the compiled vault's pure circuit (WASM): a tampered instruction
    // cannot send the buyer's NIGHT into a commitment nobody can claim.
    const commitment = Vault.pureCircuits.note_commitment(ins.merchantTipPk, ins.rho);
    if (commitment !== ins.commitment) {
      throw new AppError('VALIDATION_FAILED', 'commitment does not match merchantTipPk and rho');
    }
  } catch (e) {
    const reason = errorText(e);
    dispatch({ type: 'invalid', reason });
    props.onError?.(reason);
    return () => {
      disposed = true;
      el.replaceChildren();
    };
  }
  dispatch({ type: 'verified' }, false);
  dispatch({ type: 'wallets', wallets: discover() });

  return () => {
    disposed = true;
    connectedApi = undefined;
    el.replaceChildren();
  };
}
