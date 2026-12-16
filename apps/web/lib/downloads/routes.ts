/**
 * Signed-download landing page helpers (M4 design, docs/M4_DESIGN.md §5/§8).
 *
 * `/downloads/[token]` has no `:slug` segment — `download_tokens.token_hash` is globally unique,
 * so the raw bearer token alone is the full lookup key (same reasoning as the API route itself,
 * `apps/api/src/routes/v1/downloads.ts`). The shape check here mirrors that route's own params
 * schema (`z.string().min(1).max(256)`) purely to keep an obviously-malformed segment (empty,
 * absurdly long, containing characters that cannot be part of a URL path segment once decoded) out
 * of the logs and out of a round trip — it is NOT a security boundary. The token is a 32-byte
 * value hex-encoded by `packages/db/src/repositories/download-tokens.ts` (`randomBytes(32).toString('hex')`,
 * 64 lowercase hex characters), so the pattern below accepts exactly that shape; a value that is
 * well-formed but unknown, expired, exhausted or revoked still 404s the same way at the API — this
 * page never tries to distinguish those cases (docs/M3_DESIGN.md §10 deviation 7's "the id IS the
 * capability" rule, applied to this bearer capability too).
 *
 * Pure; unit tested in `routes.test.ts`.
 */

const DOWNLOAD_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

/** The `[token]` segment when it has the shape of a minted download token; `undefined` otherwise. */
export function parseDownloadTokenParam(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return DOWNLOAD_TOKEN_PATTERN.test(value) ? value : undefined;
}

/** Shown when the token is malformed, unknown, expired, exhausted or revoked — all the same 404. */
export const DOWNLOAD_LINK_INVALID_MESSAGE =
  'This download link is no longer valid. It may have expired, already been used, or never existed. Reload the order status page (or the receipt email) for a fresh link.';
