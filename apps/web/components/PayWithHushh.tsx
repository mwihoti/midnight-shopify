'use client';

import { Alert, AlertDescription, AlertTitle, Skeleton } from '@veilcommerce/ui';
import type {
  HushhPayInstructionsWire,
  MountHushhPayProps,
  mountHushhPay as MountFn,
} from '@veilcommerce/payments-hushh/island';
import { useEffect, useRef, useState } from 'react';

/**
 * React wrapper around the framework-free "Pay with Hushh" island.
 *
 * The island (Midnight WASM: ledger-v9 + compact-runtime 0.21.0 + midnight-js 5.0.2) is built by Vite in
 * packages/payments-hushh and published to /hushh/hushh-pay.js by scripts/hushh-sync.mjs. It is imported
 * here at RUNTIME from that URL. `turbopackIgnore` / `webpackIgnore` keep Turbopack from trying to bundle
 * it: Next.js has no supported recipe for wasm-pack "bundler" modules (docs/spikes/midnight-research.md
 * section 8), so the Next bundle never contains Midnight code. Only types are imported above.
 *
 * TESTNET ONLY: the island refuses mainnet and any wallet not on the invoice's network, and always shows
 * "TESTNET · NIGHT has no monetary value" plus the privacy statement.
 */
export interface PayWithHushhProps {
  /** `Invoice.payInstructions` as returned by the checkout API (object or JSON string). */
  instructions: HushhPayInstructionsWire | string;
  /** Public base of the zk assets (default: the published /hushh/zk). */
  zkAssetsBase?: string;
  /** URL of the island bundle (default: the published /hushh/hushh-pay.js). */
  bundleUrl?: string;
  indexer?: MountHushhPayProps['indexer'];
  proofServerUrl?: string;
  onPaid?: (receipt: { txId: string }) => void;
  onError?: (message: string) => void;
}

export const DEFAULT_HUSHH_BUNDLE_URL = '/hushh/hushh-pay.js';
export const DEFAULT_HUSHH_ZK_ASSETS_BASE = '/hushh/zk';

type IslandModule = { mountHushhPay: typeof MountFn; HUSHH_ISLAND_VERSION?: string };

/** Load the island module from its public URL without letting the bundler see the specifier. */
export function loadHushhIsland(url: string): Promise<IslandModule> {
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url) as Promise<IslandModule>;
}

type LoadState = { kind: 'loading' } | { kind: 'mounted' } | { kind: 'failed'; message: string };

export function PayWithHushh({
  instructions,
  zkAssetsBase = DEFAULT_HUSHH_ZK_ASSETS_BASE,
  bundleUrl = DEFAULT_HUSHH_BUNDLE_URL,
  indexer,
  proofServerUrl,
  onPaid,
  onError,
}: PayWithHushhProps) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let cancelled = false;
    let unmount: (() => void) | undefined;
    loadHushhIsland(bundleUrl)
      .then((mod) => {
        if (cancelled) return;
        if (typeof mod.mountHushhPay !== 'function') {
          throw new Error(`${bundleUrl} does not export mountHushhPay`);
        }
        unmount = mod.mountHushhPay(el, {
          instructions,
          zkAssetsBase,
          indexer,
          proofServerUrl,
          onPaid,
          onError,
        });
        setState({ kind: 'mounted' });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const message = e instanceof Error ? e.message : String(e);
        setState({ kind: 'failed', message });
        onError?.(message);
      });
    return () => {
      cancelled = true;
      unmount?.();
    };
    // The island owns its DOM; remount only when the inputs that define a payment change.
  }, [instructions, zkAssetsBase, bundleUrl, indexer, proofServerUrl, onPaid, onError]);

  return (
    <div data-testid="pay-with-hushh" data-state={state.kind}>
      {state.kind === 'loading' ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading the Pay with Hushh island">
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-10 w-40" />
        </div>
      ) : null}
      {state.kind === 'failed' ? (
        <Alert variant="destructive" data-testid="pay-with-hushh-unavailable">
          <AlertTitle>Island bundle unavailable</AlertTitle>
          <AlertDescription>
            Could not load {bundleUrl}: {state.message}. Run{' '}
            <code>pnpm --filter @veilcommerce/web hushh:sync</code> (needs the Compact 0.36.1
            toolchain) and reload.
          </AlertDescription>
        </Alert>
      ) : null}
      <div ref={host} />
    </div>
  );
}
