// Pure state machine behind the island's DOM. No browser APIs here so it can be unit-tested exhaustively;
// mount.ts renders a view of this state and dispatches events into it.
import type { PayStep } from './text.js';
import type { DiscoveredWallet } from './wallets.js';

export type IslandPhase =
  | 'invalid' // pay instructions failed validation (or the commitment check); nothing else is possible
  | 'no-wallet' // no 4.x connector injected
  | 'ready' // wallets listed, none connected
  | 'connecting' // connect() in flight (approval popup)
  | 'connected' // wallet on the right network; "Pay" is enabled
  | 'paying' // deposit in progress; `step` says where we are
  | 'paid'
  | 'error'; // recoverable: "Try again" returns to `connected` (or `ready` when the wallet is gone)

export type ProverChoice = 'wallet' | 'proof-server';

export interface ConnectedWallet {
  readonly name: string;
  readonly rdns: string;
  readonly networkId: string;
  readonly address: string;
}

export interface IslandState {
  readonly phase: IslandPhase;
  readonly wallets: readonly DiscoveredWallet[];
  readonly wallet: ConnectedWallet | undefined;
  readonly step: PayStep | undefined;
  readonly txId: string | undefined;
  readonly error: string | undefined;
  readonly prover: ProverChoice;
  readonly proofServerUrl: string;
  /** True once the commitment was recomputed from (merchantTipPk, rho) and matched. */
  readonly verified: boolean;
}

export type IslandEvent =
  | { type: 'invalid'; reason: string }
  | { type: 'verified' }
  | { type: 'wallets'; wallets: readonly DiscoveredWallet[] }
  | { type: 'connect-start' }
  | { type: 'connected'; wallet: ConnectedWallet }
  | { type: 'prover'; prover: ProverChoice }
  | { type: 'proof-server-url'; url: string }
  | { type: 'pay-start' }
  | { type: 'step'; step: PayStep }
  | { type: 'paid'; txId: string }
  | { type: 'fail'; error: string }
  | { type: 'retry' };

export const DEFAULT_PROOF_SERVER_URL = 'http://localhost:6300';

export function initialState(proofServerUrl: string = DEFAULT_PROOF_SERVER_URL): IslandState {
  return {
    phase: 'no-wallet',
    wallets: [],
    wallet: undefined,
    step: undefined,
    txId: undefined,
    error: undefined,
    prover: 'wallet',
    proofServerUrl,
    verified: false,
  };
}

/** Phases in which the buyer can still act on the wallet list. */
const WALLET_LIST_PHASES: ReadonlySet<IslandPhase> = new Set(['no-wallet', 'ready']);

export function reduce(state: IslandState, event: IslandEvent): IslandState {
  if (state.phase === 'invalid') return state; // terminal: a broken invoice never recovers client-side
  switch (event.type) {
    case 'invalid':
      return { ...state, phase: 'invalid', error: event.reason, step: undefined };
    case 'verified':
      return { ...state, verified: true };
    case 'wallets': {
      const wallets = event.wallets;
      if (!WALLET_LIST_PHASES.has(state.phase)) return { ...state, wallets };
      return { ...state, wallets, phase: wallets.length === 0 ? 'no-wallet' : 'ready' };
    }
    case 'connect-start':
      return state.phase === 'ready' || state.phase === 'error'
        ? { ...state, phase: 'connecting', error: undefined }
        : state;
    case 'connected':
      return state.phase === 'connecting'
        ? { ...state, phase: 'connected', wallet: event.wallet, error: undefined }
        : state;
    case 'prover':
      return { ...state, prover: event.prover };
    case 'proof-server-url':
      return { ...state, proofServerUrl: event.url };
    case 'pay-start':
      return state.phase === 'connected'
        ? { ...state, phase: 'paying', step: 'sealing', error: undefined }
        : state;
    case 'step':
      return state.phase === 'paying' ? { ...state, step: event.step } : state;
    case 'paid':
      return state.phase === 'paying'
        ? { ...state, phase: 'paid', txId: event.txId, step: undefined }
        : state;
    case 'fail':
      return state.phase === 'paid' ? state : { ...state, phase: 'error', error: event.error };
    case 'retry':
      if (state.phase !== 'error') return state;
      return {
        ...state,
        phase: state.wallet ? 'connected' : state.wallets.length === 0 ? 'no-wallet' : 'ready',
        error: undefined,
        step: undefined,
      };
    default: {
      const never: never = event;
      return never;
    }
  }
}

/** Whether "Pay" may be clicked. */
export function canPay(state: IslandState): boolean {
  return state.phase === 'connected' && state.verified;
}
