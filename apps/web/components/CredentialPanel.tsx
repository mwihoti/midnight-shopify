'use client';

import { Alert, AlertDescription, AlertTitle, Skeleton } from '@veilcommerce/ui';
import { useEffect, useRef, useState } from 'react';

import { apiBasePath } from '@/lib/api/client';

/**
 * React wrapper around the buyer "privacy credential" island (packages/midnight-credentials).
 *
 * The island (Midnight WASM: compact-runtime, ledger-v9, midnight-js 6) is built by Vite and published to
 * /credentials/credential-panel.js by scripts/credential-island-sync.mjs. It is imported at RUNTIME from that
 * URL. `turbopackIgnore` / `webpackIgnore` keep Turbopack from bundling it, so the Next bundle never contains
 * Midnight code. Only the island's mount signature is described here, locally, to avoid a workspace dependency.
 *
 * TEST NETWORK ONLY: the holder secret stays on this device, and the island states the test-network status
 * and the privacy statement itself.
 */
export interface CredentialPanelProps {
  storeSlug: string;
  orderId: string;
  entitlementId: string;
  /** URL of the island bundle (default: the published /credentials/credential-panel.js). */
  bundleUrl?: string;
  /** Public base of the proving keys and zkir (default: the published /credentials/zk). */
  zkAssetsBase?: string;
  proofServerUrl?: string;
}

interface CredentialPanelIslandOptions {
  apiBaseUrl: string;
  storeSlug: string;
  orderId: string;
  entitlementId: string;
  zkAssetsBase: string;
  proofServerUrl?: string;
}

type MountCredentialPanel = (el: HTMLElement, options: CredentialPanelIslandOptions) => () => void;

interface IslandModule {
  mountCredentialPanel: MountCredentialPanel;
}

export const DEFAULT_CREDENTIAL_BUNDLE_URL = '/credentials/credential-panel.js';
export const DEFAULT_CREDENTIAL_ZK_ASSETS_BASE = '/credentials/zk';

/** Load the island module from its public URL without letting the bundler see the specifier. */
export function loadCredentialIsland(url: string): Promise<IslandModule> {
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url) as Promise<IslandModule>;
}

type LoadState = { kind: 'loading' } | { kind: 'mounted' } | { kind: 'failed'; message: string };

export function CredentialPanel({
  storeSlug,
  orderId,
  entitlementId,
  bundleUrl = DEFAULT_CREDENTIAL_BUNDLE_URL,
  zkAssetsBase = DEFAULT_CREDENTIAL_ZK_ASSETS_BASE,
  proofServerUrl,
}: CredentialPanelProps) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let cancelled = false;
    let unmount: (() => void) | undefined;
    loadCredentialIsland(bundleUrl)
      .then((mod) => {
        if (cancelled) return;
        if (typeof mod.mountCredentialPanel !== 'function') {
          throw new Error(`${bundleUrl} does not export mountCredentialPanel`);
        }
        unmount = mod.mountCredentialPanel(el, {
          apiBaseUrl: apiBasePath(),
          storeSlug,
          orderId,
          entitlementId,
          zkAssetsBase,
          proofServerUrl,
        });
        setState({ kind: 'mounted' });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const message = e instanceof Error ? e.message : String(e);
        setState({ kind: 'failed', message });
      });
    return () => {
      cancelled = true;
      unmount?.();
    };
  }, [storeSlug, orderId, entitlementId, bundleUrl, zkAssetsBase, proofServerUrl]);

  return (
    <div data-testid="credential-panel-host" data-state={state.kind}>
      {state.kind === 'loading' ? (
        <div
          className="space-y-3"
          aria-busy="true"
          aria-label="Loading the privacy credential panel"
        >
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-10 w-40" />
        </div>
      ) : null}
      {state.kind === 'failed' ? (
        <Alert variant="destructive" data-testid="credential-panel-unavailable">
          <AlertTitle>Credential panel unavailable</AlertTitle>
          <AlertDescription>
            The panel bundle didn&apos;t load ({bundleUrl}). Run{' '}
            <code>pnpm --filter @veilcommerce/web credentials:sync</code> and refresh.
          </AlertDescription>
        </Alert>
      ) : null}
      <div ref={host} />
    </div>
  );
}
