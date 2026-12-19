import { CREDENTIAL_TEXT } from './text.js';

/** Test networks only: the island never proves or submits on a network id that mentions mainnet. */
export function assertTestNetwork(networkId: string): string {
  const normalized = networkId.trim().toLowerCase();
  if (normalized === '' || normalized.includes('mainnet')) {
    throw new Error(CREDENTIAL_TEXT.mainnetRefused);
  }
  return normalized;
}

export function assertSameNetwork(walletNetworkId: string, expectedNetworkId: string): void {
  if (assertTestNetwork(walletNetworkId) !== assertTestNetwork(expectedNetworkId)) {
    throw new Error(CREDENTIAL_TEXT.networkMismatch);
  }
}
