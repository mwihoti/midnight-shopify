/**
 * Password hashing for built-in accounts (M1 design §3.1 / §4.2, ADR-0011, THREAT_MODEL T32).
 *
 * scrypt from `node:crypto` (no native dependency, present on Vercel's Node runtime) with
 * N = 32768, r = 8, p = 1, a 32-byte random salt and a 32-byte derived key. Stored format:
 *
 *   scrypt$<N>$<r>$<p>$<salt_base64>$<hash_base64>
 *
 * The parameters travel with the hash so they can be raised later without a migration: a stored
 * hash is verified with the parameters it was created with, and re-hashed on the next login if we
 * ever decide to. `verifyPassword` never throws for a malformed stored value (returns false) and
 * compares with `timingSafeEqual`. `DUMMY_HASH` is a valid hash of a password nobody knows: the
 * login handler verifies against it when the e-mail is unknown so both failure paths do one scrypt.
 */
import {
  randomBytes,
  scrypt as scryptCallback,
  type ScryptOptions,
  timingSafeEqual,
} from 'node:crypto';

/** Promise wrapper (util.promisify picks the overload without options). */
function scrypt(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, options, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export const SCRYPT_N = 32768;
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
export const SCRYPT_KEY_LENGTH = 32;
export const SCRYPT_SALT_LENGTH = 32;
/** scrypt needs ~128 * N * r bytes (32 MiB here); Node's default ceiling is exactly that, so raise it. */
const SCRYPT_MAX_MEMORY = 128 * 1024 * 1024;

const FORMAT = 'scrypt';
const SEPARATOR = '$';

/**
 * Precomputed with the parameters above from a random 32-byte password that was discarded. Used
 * only to equalise timing for unknown e-mails; it can never verify a real login because the
 * password is unknown to everyone, this code included.
 */
export const DUMMY_HASH =
  'scrypt$32768$8$1$ibFPG8tvX8f8pBHciOAKPNszaiK0/wRUflxu59QJozw=$OuAalQifJ0iACyGzV66pZupmS95+m3OaLWKpvu7eHmY=';

interface ScryptParameters {
  N: number;
  r: number;
  p: number;
}

async function derive(
  password: string,
  salt: Buffer,
  params: ScryptParameters,
  keyLength: number,
): Promise<Buffer> {
  return scrypt(password, salt, keyLength, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: SCRYPT_MAX_MEMORY,
  });
}

/** Hash `password` (as typed, never normalised) with a fresh salt. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_LENGTH);
  const params = { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P };
  const key = await derive(password, salt, params, SCRYPT_KEY_LENGTH);
  return [
    FORMAT,
    String(params.N),
    String(params.r),
    String(params.p),
    salt.toString('base64'),
    key.toString('base64'),
  ].join(SEPARATOR);
}

interface ParsedHash extends ScryptParameters {
  salt: Buffer;
  hash: Buffer;
}

const POSITIVE_INT = /^[1-9]\d*$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Parse a stored hash; undefined when the value is not one of ours (never throws). */
export function parseStoredHash(stored: string): ParsedHash | undefined {
  const parts = stored.split(SEPARATOR);
  if (parts.length !== 6 || parts[0] !== FORMAT) return undefined;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  if (![n, r, p].every((value) => POSITIVE_INT.test(value))) return undefined;
  if (!BASE64.test(saltB64) || !BASE64.test(hashB64)) return undefined;
  const N = Number(n);
  // N must be a power of two > 1 for scrypt; refuse anything else before handing it to crypto.
  if (N < 2 || (N & (N - 1)) !== 0) return undefined;
  const salt = Buffer.from(saltB64, 'base64');
  const hash = Buffer.from(hashB64, 'base64');
  if (salt.length === 0 || hash.length === 0) return undefined;
  return { N, r: Number(r), p: Number(p), salt, hash };
}

/**
 * Constant-time check of `password` against a stored hash. Returns false for a wrong password AND
 * for a malformed stored value (after still spending one scrypt so the timing does not reveal
 * which). Never throws.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseStoredHash(stored);
  // Malformed stored value: still derive against the dummy so the cost is the same, then refuse.
  const target = parsed ?? parseStoredHash(DUMMY_HASH);
  if (!target) return false;
  try {
    const candidate = await derive(password, target.salt, target, target.hash.length);
    const matches =
      candidate.length === target.hash.length && timingSafeEqual(candidate, target.hash);
    return parsed !== undefined && matches;
  } catch {
    return false;
  }
}
