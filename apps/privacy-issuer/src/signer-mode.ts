import type { MidnightEndpoints } from '@veilcommerce/midnight';

export interface ChainSignerSettings {
  readonly endpoints: MidnightEndpoints;
  readonly walletSeedRef: string;
  readonly privateStatePassword: string;
}

export interface SignerModeInput {
  readonly contractAddress: string | null | undefined;
  readonly walletSeedRef: string | undefined;
  readonly privateStatePassword: string | undefined;
  readonly endpoints: MidnightEndpoints;
}

/**
 * Chain submission is selected only when the issuer knows which contract to write to AND which
 * wallet pays for it. Partial configuration is refused rather than silently falling back to the
 * simulation, because a deployment that intended to submit must not appear to succeed locally.
 */
export function resolveChainSettings(input: SignerModeInput): ChainSignerSettings | undefined {
  if (!input.contractAddress && input.walletSeedRef === undefined) return undefined;
  if (!input.contractAddress || input.walletSeedRef === undefined) {
    throw new Error('chain mode needs both MIDNIGHT_CONTRACT_ADDRESS and MIDNIGHT_WALLET_SEED_REF');
  }
  if (input.privateStatePassword === undefined) {
    throw new Error('MIDNIGHT_PRIVATE_STATE_PASSWORD is required in chain mode');
  }
  return {
    endpoints: input.endpoints,
    walletSeedRef: input.walletSeedRef,
    privateStatePassword: input.privateStatePassword,
  };
}
