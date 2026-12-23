// Buyer "Midnight credential" panel: plain-DOM rendering of the claim, prove and verify flow. No framework,
// so the bundle apps/web loads at runtime stays small. Built with textContent only (never innerHTML from
// data). The holder secret and salt stay in this module's closure and in localStorage: they are never
// written to the DOM, to an error message or to the onStateChange payload.
import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';
import {
  bytesToHex,
  commitmentFor,
  entitlementIdBytes,
  hexToBytes,
  holderPublicKeyHex,
  signClaim,
} from '@veilcommerce/midnight/credential';

import { createCredentialApi, type CredentialApi, type ChallengeDescriptor } from './api.js';
import {
  ensureHolderOpening,
  loadHolderOpening,
  type HolderOpening,
  type KeyValueStore,
} from './holder-store.js';
import { assertTestNetwork } from './network.js';
import {
  isTerminalChallengeStatus,
  panelForDescriptor,
  type CredentialDescriptor,
  type PanelState,
} from './state.js';
import { CREDENTIAL_PRIVACY_STATEMENT, CREDENTIAL_TESTNET_LABEL, CREDENTIAL_TEXT } from './text.js';
import { discoverWallets, type DiscoveredWallet } from './wallets.js';
import type { ProveRequest, ProveResult } from './prove.js';

export interface MountCredentialPanelOptions {
  readonly apiBaseUrl: string;
  readonly storeSlug: string;
  readonly orderId: string;
  readonly entitlementId: string;
  /** Parent directory of the published purchase-entitlement zk assets (keys/, zkir/, compiler/). */
  readonly zkAssetsBase: string;
  readonly proofServerUrl?: string | undefined;
  readonly onStateChange?: ((state: PanelState) => void) | undefined;
}

/** Seams for tests. Production leaves them unset. */
export interface MountCredentialPanelInternals {
  readonly fetchImpl?: typeof fetch | undefined;
  readonly storage?: KeyValueStore | undefined;
  readonly discover?: (() => DiscoveredWallet[]) | undefined;
  readonly prove?: ((request: ProveRequest) => Promise<ProveResult>) | undefined;
  readonly now?: (() => number) | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly origin?: string | undefined;
}

const DEFAULT_PROOF_SERVER_URL = 'http://localhost:6300';
const DEFAULT_POLL_MS = 3000;

type Attrs = Record<string, string | boolean | ((ev: Event) => void) | undefined>;

function h<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Attrs = {},
  children: ReadonlyArray<Node | string | undefined | false> = [],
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
    if (child === undefined || child === false) continue;
    el.append(typeof child === 'string' ? doc.createTextNode(child) : child);
  }
  return el;
}

const STYLE = `
.credential-panel{font:14px/1.45 system-ui,sans-serif;max-width:36rem;border:1px solid #c9c9c9;border-radius:12px;padding:16px;display:grid;gap:12px;background:#fff;color:#111}
.credential-panel *{box-sizing:border-box}
.credential-panel h2{margin:0;font-size:18px}
.credential-panel-badge{display:inline-block;border:2px dashed #b45309;color:#7c2d12;background:#fef3c7;border-radius:999px;padding:2px 10px;font-weight:600;font-size:12px;justify-self:start}
.credential-panel-muted{color:#555;font-size:12px}
.credential-panel-privacy{border:1px solid #e5e5e5;border-radius:8px;padding:10px}
.credential-panel button{font:inherit;border-radius:8px;border:1px solid #333;background:#111;color:#fff;padding:8px 14px;cursor:pointer}
.credential-panel button[disabled]{opacity:.5;cursor:not-allowed}
.credential-panel button.secondary{background:#fff;color:#111}
.credential-panel-error{border:1px solid #b91c1c;background:#fef2f2;color:#7f1d1d;border-radius:8px;padding:8px}
.credential-panel-ok{border:1px solid #15803d;background:#f0fdf4;color:#14532d;border-radius:8px;padding:8px;word-break:break-all}
.credential-panel-wallets{display:grid;gap:6px}
.credential-panel input[type=url]{font:inherit;width:100%;padding:6px 8px;border:1px solid #999;border-radius:6px}
`;

function errorMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw.replace(/(https?|wss?):\/\/[^\s'"]*@/gi, '$1://***@');
}

export function mountCredentialPanel(
  el: HTMLElement,
  options: MountCredentialPanelOptions,
  internals: MountCredentialPanelInternals = {},
): () => void {
  const doc = el.ownerDocument;
  const origin = internals.origin ?? doc.defaultView?.location.origin ?? '';
  const now = internals.now ?? (() => Date.now());
  const discover = internals.discover ?? (() => discoverWallets(globalThis));
  const pollMs = internals.pollIntervalMs ?? DEFAULT_POLL_MS;
  const storage: KeyValueStore =
    internals.storage ?? (doc.defaultView?.localStorage as KeyValueStore);
  const api: CredentialApi = createCredentialApi({
    apiBaseUrl: options.apiBaseUrl,
    storeSlug: options.storeSlug,
    orderId: options.orderId,
    entitlementId: options.entitlementId,
    fetchImpl: internals.fetchImpl,
  });
  const prove =
    internals.prove ??
    ((request: ProveRequest) => import('./prove.js').then((m) => m.proveOwnership(request)));

  let state: PanelState = { kind: 'loading', message: CREDENTIAL_TEXT.loading };
  let descriptor: CredentialDescriptor | undefined;
  let disposed = false;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let txId: string | undefined;
  let proveAvailable = false;
  let wallets: DiscoveredWallet[] | undefined;
  let proofServerUrl = options.proofServerUrl ?? DEFAULT_PROOF_SERVER_URL;
  let useProofServer = false;

  const root = h(doc, 'section', { class: 'credential-panel', 'data-testid': 'credential-panel' });
  const style = h(doc, 'style', {});
  style.textContent = STYLE;
  el.replaceChildren(style, root);

  const setState = (next: PanelState): void => {
    if (disposed) return;
    state = next;
    options.onStateChange?.(state);
    render();
  };

  const fail = (message: string): void => setState({ kind: 'error', message });
  const guard = (task: () => Promise<void>): void => {
    task().catch((e: unknown) => fail(errorMessage(e)));
  };

  // ── Loading ────────────────────────────────────────────────────────────────────────────────────────

  async function refresh(): Promise<void> {
    if (disposed) return;
    setState({ kind: 'loading', message: CREDENTIAL_TEXT.loading });
    const outcome = await api.getDescriptor();
    if (disposed) return;
    if (!outcome.ok) return fail(outcome.message);
    const value = outcome.value;
    descriptor = value;
    if (value.contractAddress === null) return fail(CREDENTIAL_TEXT.notEnabled);
    try {
      assertTestNetwork(value.networkId);
    } catch (e) {
      return fail(errorMessage(e));
    }
    if (!value.claimed) {
      try {
        ensureHolderOpening(storage, options.entitlementId);
      } catch {
        return fail(CREDENTIAL_TEXT.unavailable);
      }
      return setState({ kind: 'unclaimed' });
    }
    if (!loadHolderOpening(storage, options.entitlementId))
      return fail(CREDENTIAL_TEXT.missingLocalSecret);
    proveAvailable = value.credentialStatus === 'active';
    setState(panelForDescriptor(value, CREDENTIAL_TEXT));
  }

  // ── Claim ──────────────────────────────────────────────────────────────────────────────────────────

  async function claim(): Promise<void> {
    if (!descriptor || disposed) return;
    const stored = loadHolderOpening(storage, options.entitlementId);
    if (!stored) return fail(CREDENTIAL_TEXT.unavailable);
    setState({ kind: 'claiming', message: CREDENTIAL_TEXT.claiming });
    const opening: HolderOpening = stored;
    const scope = hexToBytes(descriptor.scopeHex);
    const commitment = bytesToHex(
      commitmentFor({
        holderSecret: opening.holderSecret,
        salt: opening.salt,
        scope,
        entitlementId: entitlementIdBytes(options.entitlementId),
      }),
    );
    // The claim signature covers a server-issued one-time nonce (claimMessage v2, THREAT_MODEL
    // T11), so fetch it first; it is spent by the claim below, and a retry fetches a fresh one.
    const nonce = await api.createClaimChallenge();
    if (disposed) return;
    if (!nonce.ok) return fail(nonce.message);
    const outcome = await api.claim({
      commitment,
      holderPublicKey: holderPublicKeyHex(opening.holderSecret),
      signature: signClaim(
        opening.holderSecret,
        options.entitlementId,
        commitment,
        nonce.value.challenge,
      ),
      challenge: nonce.value.challenge,
    });
    if (disposed) return;
    if (!outcome.ok) {
      // Two distinct 400s: a spent/expired one-time nonce just wants another click (a replayed
      // request or a >10min-old tab); only a genuine signature rejection blames the device key.
      if (outcome.status === 400) {
        return fail(
          outcome.staleChallenge
            ? CREDENTIAL_TEXT.staleChallenge
            : CREDENTIAL_TEXT.invalidSignature,
        );
      }
      return fail(outcome.message);
    }
    await refresh();
  }

  // ── Prove ──────────────────────────────────────────────────────────────────────────────────────────

  function startProve(): void {
    if (!descriptor || descriptor.credentialStatus !== 'active') return;
    wallets = discover();
    setState({
      kind: 'proving',
      message: wallets.length === 0 ? CREDENTIAL_TEXT.noWallet : CREDENTIAL_TEXT.chooseWallet,
    });
  }

  function connectWallet(wallet: DiscoveredWallet): void {
    if (!descriptor) return;
    const networkId = descriptor.networkId;
    // connect() MUST run synchronously inside the click handler (wallet popup rules).
    let pending: Promise<ConnectedAPI>;
    try {
      pending = wallet.api.connect(networkId);
    } catch (e) {
      return fail(errorMessage(e));
    }
    setState({ kind: 'proving', message: CREDENTIAL_TEXT.proving });
    void pending
      .then((connected) => proveWith(connected))
      .catch((e: unknown) => fail(errorMessage(e)));
  }

  async function proveWith(connected: ConnectedAPI): Promise<void> {
    if (!descriptor || disposed) return;
    const outcome = await api.createChallenge();
    if (disposed) return;
    if (!outcome.ok) return fail(outcome.message);
    const challenge: ChallengeDescriptor = outcome.value;
    if (challenge.scopeHex !== descriptor.scopeHex) return fail(CREDENTIAL_TEXT.unavailable);
    const opening = loadHolderOpening(storage, options.entitlementId);
    if (!opening) return fail(CREDENTIAL_TEXT.missingLocalSecret);
    try {
      const result = await prove({
        api: connected,
        networkId: challenge.networkId,
        contractAddress: challenge.contractAddress,
        zkAssetsBase: options.zkAssetsBase,
        origin,
        opening,
        scope: hexToBytes(challenge.scopeHex),
        entitlementId: hexToBytes(challenge.entitlementIdHex),
        challenge: hexToBytes(challenge.challenge),
        epoch: BigInt(challenge.epoch),
        deadline: BigInt(challenge.deadline),
        proofServerUrl: useProofServer ? proofServerUrl : undefined,
      });
      if (disposed) return;
      txId = result.txId;
      setState({ kind: 'proving', message: CREDENTIAL_TEXT.verifying, txId });
      poll(challenge.challengeId, challenge.deadline);
    } catch (e) {
      fail(errorMessage(e));
    }
  }

  function poll(challengeId: string, deadline: number): void {
    const tick = async (): Promise<void> => {
      if (disposed) return;
      if (now() / 1000 >= deadline) {
        return setState({
          kind: 'expired',
          message: CREDENTIAL_TEXT.expired,
          ...(txId ? { txId } : {}),
        });
      }
      const outcome = await api.getChallenge(challengeId);
      if (disposed) return;
      if (outcome.ok && isTerminalChallengeStatus(outcome.value.status)) {
        return outcome.value.status === 'verified'
          ? setState({
              kind: 'verified',
              message: CREDENTIAL_TEXT.verified,
              ...(txId ? { txId } : {}),
            })
          : setState({
              kind: 'expired',
              message: CREDENTIAL_TEXT.expired,
              ...(txId ? { txId } : {}),
            });
      }
      pollTimer = setTimeout(() => void tick(), pollMs);
    };
    void tick();
  }

  // ── Rendering ──────────────────────────────────────────────────────────────────────────────────────

  function render(): void {
    if (disposed) return;
    const children: Node[] = [
      h(doc, 'h2', {}, [CREDENTIAL_TEXT.title]),
      h(doc, 'span', { class: 'credential-panel-badge' }, [CREDENTIAL_TESTNET_LABEL]),
      h(doc, 'p', { class: 'credential-panel-privacy' }, [CREDENTIAL_PRIVACY_STATEMENT]),
    ];

    const message = state.message;
    if (state.kind === 'error') {
      children.push(
        h(doc, 'p', { class: 'credential-panel-error', role: 'alert' }, [
          message ?? CREDENTIAL_TEXT.unavailable,
        ]),
      );
    } else if (message) {
      children.push(h(doc, 'p', { role: 'status', 'aria-live': 'polite' }, [message]));
    }

    if (
      state.kind === 'unclaimed' ||
      (state.kind === 'error' && descriptor && !descriptor.claimed && descriptor.contractAddress)
    ) {
      children.push(
        h(doc, 'p', { class: 'credential-panel-muted' }, [CREDENTIAL_TEXT.deviceWarning]),
        h(
          doc,
          'button',
          { type: 'button', 'data-testid': 'credential-claim', onclick: () => guard(claim) },
          [CREDENTIAL_TEXT.claimButton],
        ),
      );
    }

    if (proveAvailable && !txId && (state.kind === 'claimed' || state.kind === 'error')) {
      children.push(
        h(
          doc,
          'button',
          { type: 'button', 'data-testid': 'credential-prove', onclick: startProve },
          [CREDENTIAL_TEXT.proveButton],
        ),
      );
    }

    if (state.kind === 'proving' && wallets && wallets.length > 0 && !txId) {
      children.push(
        h(
          doc,
          'div',
          { class: 'credential-panel-wallets', 'data-testid': 'credential-wallets' },
          wallets.map((wallet) =>
            h(
              doc,
              'button',
              {
                type: 'button',
                class: 'secondary',
                'data-testid': 'credential-wallet',
                onclick: () => connectWallet(wallet),
              },
              [wallet.name],
            ),
          ),
        ),
      );
      children.push(
        h(doc, 'label', {}, [
          h(doc, 'input', {
            type: 'checkbox',
            'data-testid': 'credential-proof-server-toggle',
            onchange: (ev: Event) => {
              useProofServer = (ev.target as HTMLInputElement).checked;
              render();
            },
          }),
          ' ',
          CREDENTIAL_TEXT.proofServerLabel,
        ]),
      );
      if (useProofServer) {
        children.push(
          h(doc, 'input', {
            type: 'url',
            value: proofServerUrl,
            'aria-label': 'Proof server URL',
            'data-testid': 'credential-proof-server-url',
            oninput: (ev: Event) => {
              proofServerUrl = (ev.target as HTMLInputElement).value;
            },
          }),
        );
      }
    }

    if (state.kind === 'verified' && txId) {
      children.push(
        h(doc, 'p', { class: 'credential-panel-ok', 'data-testid': 'credential-tx' }, [
          `Transaction ${txId}`,
        ]),
      );
    }

    if (
      state.kind === 'error' ||
      state.kind === 'expired' ||
      descriptor?.credentialStatus === 'issuing'
    ) {
      if (descriptor?.claimed) {
        children.push(
          h(doc, 'button', { type: 'button', class: 'secondary', onclick: () => guard(refresh) }, [
            CREDENTIAL_TEXT.refresh,
          ]),
        );
      }
    }

    root.replaceChildren(...children);
  }

  guard(refresh);

  return () => {
    disposed = true;
    if (pollTimer !== undefined) clearTimeout(pollTimer);
    el.replaceChildren();
  };
}
