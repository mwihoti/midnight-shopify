// Network registry: the Hushh contract addresses per Midnight network, so
// integrators pick a network by name instead of pasting addresses.

import { DEPLOYMENTS } from './networks.generated.js';

export type NetworkId = 'undeployed' | 'preview' | 'preprod' | 'mainnet';

export interface HushhNetwork {
  networkId: string;
  /** hushh_vault contract address (hex). */
  vault: string;
  /** night_registry contract address (hex). */
  registry: string;
  /** Social/email attester public key sealed into the registry. */
  attesterPk?: { x: string; y: string };
}

export const NETWORKS: Readonly<Record<string, HushhNetwork>> = DEPLOYMENTS;

/** Look up a network by id ("local" is accepted for "undeployed"), or pass a custom one through. */
export function getNetwork(network: NetworkId | 'local' | HushhNetwork): HushhNetwork {
  if (typeof network !== 'string') return network;
  const id = network === 'local' ? 'undeployed' : network;
  const n = NETWORKS[id];
  if (!n) {
    throw new Error(`Hushh is not deployed on "${network}" (known: ${Object.keys(NETWORKS).join(', ')})`);
  }
  return n;
}
