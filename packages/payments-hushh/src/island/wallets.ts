// Midnight DApp Connector discovery. Wallets inject themselves under `window.midnight.<uuid>` (never a
// fixed key); we list every injected connector whose `apiVersion` is a 4.x release
// (@midnightntwrk/dapp-connector-api 4.1.0) and let the buyer pick one.
import type { InitialAPI } from '@midnightntwrk/dapp-connector-api';

export const SUPPORTED_CONNECTOR_MAJOR = 4;
/** Reverse-DNS id Lace reports. */
export const LACE_RDNS = 'io.lace.wallet';

export interface DiscoveredWallet {
  /** Key under `window.midnight` (opaque, typically a UUID). */
  readonly key: string;
  readonly rdns: string;
  readonly name: string;
  readonly icon: string;
  readonly apiVersion: string;
  readonly api: InitialAPI;
}

function majorOf(apiVersion: string): number | undefined {
  const m = /^\s*v?(\d+)\./.exec(apiVersion);
  return m ? Number(m[1]) : undefined;
}

function isInitialApi(value: unknown): value is InitialAPI {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { connect?: unknown }).connect === 'function' &&
    typeof (value as { apiVersion?: unknown }).apiVersion === 'string'
  );
}

/**
 * Enumerate injected connectors. `root` defaults to `globalThis` (the page's `window`); tests pass a fake.
 * Entries that are not objects, have no `connect`, or report another API major are ignored; the result is
 * sorted by name so the list is stable across reloads.
 */
export function discoverWallets(root: unknown = globalThis): DiscoveredWallet[] {
  const midnight = (root as { midnight?: unknown } | undefined)?.midnight;
  if (typeof midnight !== 'object' || midnight === null) return [];
  const out: DiscoveredWallet[] = [];
  for (const [key, candidate] of Object.entries(midnight as Record<string, unknown>)) {
    if (!isInitialApi(candidate)) continue;
    if (majorOf(candidate.apiVersion) !== SUPPORTED_CONNECTOR_MAJOR) continue;
    out.push({
      key,
      rdns: typeof candidate.rdns === 'string' ? candidate.rdns : '',
      name:
        typeof candidate.name === 'string' && candidate.name ? candidate.name : 'Midnight wallet',
      icon: typeof candidate.icon === 'string' ? candidate.icon : '',
      apiVersion: candidate.apiVersion,
      api: candidate,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}
