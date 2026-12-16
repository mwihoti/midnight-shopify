/**
 * Symmetric envelope for `payment_accounts.secret_ref` (M3, ADR-0013).
 *
 * The plan calls `secret_ref` "an opaque reference into encrypted secret storage (KMS/vault
 * path)" and the schema comment repeats it. No KMS or vault exists in this MVP (plan section 1:
 * no paid infrastructure) and none is introduced here: the "encrypted secret storage" is this
 * module, and the "reference" stored in the column IS the ciphertext, sealed with a server-held
 * symmetric key (`SECRET_ENCRYPTION_KEY`) that never leaves process memory. This is the same
 * shape the project already uses for `STORAGE_SINK_SECRET` and `SESSION_SECRET`: one operator
 * secret, read from the environment at boot, never written to the database or logs.
 *
 * Used for exactly one thing in M3: a payment provider's non-public credential (e.g. a Request
 * Network API key), which the merchant pastes once in the dashboard. The merchant's own account
 * identifier (a Request Network Client ID, a Hushh `.night` name) is NOT secret and lives in
 * `payment_accounts.external_account_ref` / `settlement_config` instead - see
 * `docs/ADRs/0013-payment-account-secret-encryption.md`.
 *
 * AEAD (AES-256-GCM): the authentication tag means a tampered or truncated ciphertext fails to
 * open rather than decrypting to garbage. A fresh random IV every call, so sealing the same
 * plaintext twice never produces the same envelope (no reuse to correlate).
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

import { AppError } from './errors.js';

export const SECRET_BOX_VERSION = 'v1' as const;
const ALGORITHM = 'aes-256-gcm';
export const SECRET_BOX_KEY_BYTES = 32;
const IV_BYTES = 12;
const PART_COUNT = 4;

/**
 * Decoded from a hex string (`openssl rand -hex 32`), matching every other secret in this repo.
 * `Buffer.from(x, 'hex')` does not throw on invalid hex - it stops decoding at the first bad
 * character - so the length check below is what actually rejects a malformed key, not a catch.
 */
export function decodeSecretBoxKey(keyHex: string): Buffer {
  const key = Buffer.from(keyHex, 'hex');
  if (key.length !== SECRET_BOX_KEY_BYTES) {
    throw new AppError(
      'INTERNAL',
      `SECRET_ENCRYPTION_KEY must decode to exactly ${SECRET_BOX_KEY_BYTES} bytes (got ${key.length})`,
    );
  }
  return key;
}

/**
 * Seal `plaintext` for storage. The envelope is self-describing (`v1.<iv>.<ciphertext>.<tag>`,
 * each part base64url) so a future format change can be told apart from this one without a side
 * channel.
 */
export function sealSecret(plaintext: string, keyHex: string): string {
  const key = decodeSecretBoxKey(keyHex);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    SECRET_BOX_VERSION,
    iv.toString('base64url'),
    ciphertext.toString('base64url'),
    tag.toString('base64url'),
  ].join('.');
}

/**
 * Open an envelope `sealSecret` produced. Throws `AppError('INTERNAL', ...)` on a malformed
 * envelope, a wrong key or a tampered ciphertext — callers must not use the message to distinguish
 * those cases, only to log that the secret could not be recovered.
 */
export function openSecret(sealed: string, keyHex: string): string {
  const parts = sealed.split('.');
  if (parts.length !== PART_COUNT || parts[0] !== SECRET_BOX_VERSION) {
    throw new AppError('INTERNAL', 'secret envelope is not a recognised version');
  }
  const [, ivPart, ciphertextPart, tagPart] = parts as [string, string, string, string];
  const key = decodeSecretBoxKey(keyHex);
  let iv: Buffer;
  let ciphertext: Buffer;
  let tag: Buffer;
  try {
    iv = Buffer.from(ivPart, 'base64url');
    ciphertext = Buffer.from(ciphertextPart, 'base64url');
    tag = Buffer.from(tagPart, 'base64url');
  } catch (cause) {
    throw new AppError('INTERNAL', 'secret envelope is not valid base64url', { cause });
  }
  if (iv.length !== IV_BYTES) {
    throw new AppError('INTERNAL', 'secret envelope has an invalid IV length');
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch (cause) {
    // Wrong key or tampered/truncated ciphertext both land here (GCM tag check failure throws).
    throw new AppError('INTERNAL', 'secret envelope could not be opened', { cause });
  }
}

/**
 * Keyed blind index (hex HMAC-SHA256), e.g. `orders.customer_email_hash`: lets a "find my orders"
 * lookup match an email without storing or indexing the plaintext, and without the one-way,
 * unkeyed hash a stolen table could brute-force against a common email list. Same key material as
 * {@link sealSecret}; a deployment that wants key separation can pass a HKDF-derived key instead.
 */
export function hmacHex(value: string, keyHex: string): string {
  const key = decodeSecretBoxKey(keyHex);
  return createHmac('sha256', key).update(value, 'utf8').digest('hex');
}
