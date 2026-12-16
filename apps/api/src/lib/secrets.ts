/**
 * `SECRET_ENCRYPTION_KEY` guard shared by every route that seals or opens a payment secret
 * (payment-accounts, checkout, webhooks). Same shape as `requireStoragePort` in `storage.ts`: an
 * unset key is a `503 UPSTREAM_UNAVAILABLE` naming the variable, never a 500.
 */
import type { ApiEnv } from '@veilcommerce/config';
import { AppError } from '@veilcommerce/shared';

export function requireSecretEncryptionKey(env: ApiEnv): string {
  if (!env.SECRET_ENCRYPTION_KEY) {
    throw new AppError(
      'UPSTREAM_UNAVAILABLE',
      'SECRET_ENCRYPTION_KEY is not set; cannot seal or open a payment secret',
      { details: { reason: 'secret_encryption_key_not_configured' } },
    );
  }
  return env.SECRET_ENCRYPTION_KEY;
}
