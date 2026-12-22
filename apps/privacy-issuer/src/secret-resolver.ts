/**
 * Resolves `ISSUER_SECRET_REF` into real key material (M5). `env.ts`'s schema already refuses
 * anything that LOOKS like raw key material; this module decides what each surviving reference
 * SCHEME actually does.
 *
 * Only `local-dev://<name>` is implemented: it deterministically derives a 32-byte secret from the
 * name via SHA-256, so the same reference always re-derives the same simulated issuer key (stable
 * across process restarts) without ever storing or logging real key material. This is appropriate
 * ONLY for the in-process simulation signer (`./midnight-simulation-signer.js`, backed by
 * `@veilcommerce/midnight`'s `PurchaseEntitlementSimulation`) - never for a real deployment, since
 * there is no secret entropy beyond the reference string itself.
 *
 * Every other scheme (`vault://`, `arn:aws:kms:...`, `projects/.../secrets/...`) names a real
 * secret-storage backend this build does not integrate with yet - OWNER-BLOCKED, the same
 * documented gap as the non-`fake` payment adapters' live credentials (docs/M3_REPORT.md). Callers
 * must treat {@link UnsupportedSecretBackendError} as "stay `not_configured`", not a crash.
 */
import { createHash } from 'node:crypto';

import { GENESIS_DEV_SEED } from '@veilcommerce/midnight/chain';

export class UnsupportedSecretBackendError extends Error {
  override readonly name = 'UnsupportedSecretBackendError';
  constructor(readonly scheme: string) {
    super(
      `ISSUER_SECRET_REF scheme "${scheme}" has no secret-backend integration in this build ` +
        '(only local-dev:// is implemented, for the in-process simulation signer); wire a real ' +
        'vault/KMS client before using this scheme',
    );
  }
}

const SCHEME_REF = /^([a-z][a-z0-9+.-]*):\/\/(.+)$/i;
const LOCAL_DEV_SCHEME = 'local-dev';

/**
 * NOT a real key derivation function - the only "secret" here is the reference string itself.
 * Fine because this key never signs for a real network; see the file header.
 */
export function resolveLocalDevSecret(name: string): Uint8Array {
  return new Uint8Array(
    createHash('sha256').update(`veilcommerce:local-dev-issuer-key:${name}`).digest(),
  );
}

/** Throws {@link UnsupportedSecretBackendError} for any scheme other than `local-dev://`. */
export function resolveIssuerSecretKey(ref: string): Uint8Array {
  const match = SCHEME_REF.exec(ref);
  const scheme = match?.[1]?.toLowerCase();
  const name = match?.[2];
  if (scheme === LOCAL_DEV_SCHEME && name !== undefined) {
    return resolveLocalDevSecret(name);
  }
  throw new UnsupportedSecretBackendError(scheme ?? ref);
}

const DEVNET_GENESIS_SCHEME = 'devnet-genesis';

/**
 * Resolves the chain wallet's seed. `local-dev://` gives a deterministic key that holds no funds, so
 * on a devnet the issuer's wallet needs the public genesis dev seed, which the undeployed network pre-funds.
 * `devnet-genesis://` is refused on every other network, and the seed is the same public constant
 * `assertSeedAllowed` refuses outside `undeployed`.
 */
export function resolveWalletSeed(ref: string, networkId: string): Uint8Array {
  const match = SCHEME_REF.exec(ref);
  if (match?.[1]?.toLowerCase() === DEVNET_GENESIS_SCHEME) {
    if (networkId !== 'undeployed') {
      throw new Error(
        `MIDNIGHT_WALLET_SEED_REF "${DEVNET_GENESIS_SCHEME}://" is only valid on the undeployed network`,
      );
    }
    return new Uint8Array(Buffer.from(GENESIS_DEV_SEED, 'hex'));
  }
  return resolveIssuerSecretKey(ref);
}
