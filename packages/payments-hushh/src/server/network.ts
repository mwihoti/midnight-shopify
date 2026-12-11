// Network selection for the server adapter. Only `undeployed` (local devnet) and `preprod` (where Hushh is
// deployed) are valid; `preview` is refused because Hushh is not deployed there, and anything containing
// "mainnet" is refused unconditionally (NIGHT on the test networks has no monetary value; nothing in this
// package may ever target real value).
import { AppError } from '@veilcommerce/shared';

import type { HushhNetwork } from '../../vendor/hushh-sdk/src/networks.js';
import { DEPLOYMENTS } from '../../vendor/hushh-sdk/src/networks.generated.js';
import { isMainnetLike } from '../common/encoding.js';

export const HUSHH_NETWORK_IDS = ['undeployed', 'preprod'] as const;
export type HushhNetworkId = (typeof HUSHH_NETWORK_IDS)[number];

/** A resolved network: id plus the two contract addresses (64 lower-case hex). */
export interface ResolvedHushhNetwork {
  readonly networkId: HushhNetworkId;
  readonly vault: string;
  readonly registry: string;
}

export type HushhNetworkInput = HushhNetworkId | HushhNetwork | ResolvedHushhNetwork;

const ADDRESS_RE = /^[0-9a-f]{64}$/;

function normalizeAddress(value: string, field: string): string {
  const clean = value.trim().toLowerCase().replace(/^0x/, '');
  if (!ADDRESS_RE.test(clean)) {
    throw new AppError('VALIDATION_FAILED', `${field} must be a 32-byte hex contract address`, {
      details: { field },
    });
  }
  return clean;
}

export function assertHushhNetworkId(networkId: string): HushhNetworkId {
  if (isMainnetLike(networkId)) {
    throw new AppError('FORBIDDEN', 'Hushh adapter refuses mainnet networks (testnet only)', {
      details: { networkId },
    });
  }
  if (!(HUSHH_NETWORK_IDS as readonly string[]).includes(networkId)) {
    throw new AppError(
      'VALIDATION_FAILED',
      `Hushh network must be one of ${HUSHH_NETWORK_IDS.join(' | ')} (not deployed on preview)`,
      { details: { networkId } },
    );
  }
  return networkId as HushhNetworkId;
}

/**
 * Resolve a network id (vendored upstream deployment addresses) or a custom `{networkId, vault, registry}`
 * (our own localnet deploy), with optional address overrides from HUSHH_VAULT_ADDRESS / HUSHH_REGISTRY_ADDRESS.
 * Upstream's `undeployed` addresses are only valid for THEIR localnet; ours must pass overrides.
 */
export function resolveHushhNetwork(
  network: HushhNetworkInput,
  overrides: { vault?: string | undefined; registry?: string | undefined } = {},
): ResolvedHushhNetwork {
  let base: { networkId: string; vault: string; registry: string };
  if (typeof network === 'string') {
    const id = assertHushhNetworkId(network);
    base = DEPLOYMENTS[id];
  } else {
    base = network;
  }
  const networkId = assertHushhNetworkId(base.networkId);
  return {
    networkId,
    vault: normalizeAddress(overrides.vault ?? base.vault, 'vault'),
    registry: normalizeAddress(overrides.registry ?? base.registry, 'registry'),
  };
}

/** Build the network from the `@veilcommerce/config` server env fields (subset, by name). */
export function hushhNetworkFromEnv(env: {
  readonly HUSHH_NETWORK: string;
  readonly HUSHH_VAULT_ADDRESS?: string | undefined;
  readonly HUSHH_REGISTRY_ADDRESS?: string | undefined;
}): ResolvedHushhNetwork {
  return resolveHushhNetwork(assertHushhNetworkId(env.HUSHH_NETWORK), {
    vault: env.HUSHH_VAULT_ADDRESS,
    registry: env.HUSHH_REGISTRY_ADDRESS,
  });
}
