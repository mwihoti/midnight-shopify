/**
 * Download-token repository (M4 design, docs/M4_DESIGN.md §4-5). A token is a random bearer
 * secret; only its SHA-256 hash is ever written here (schema comment on `download_tokens`). The
 * raw value is generated once, handed to the caller, and never recoverable again - `mint` is the
 * only way to produce one, and there is no "find the existing token" lookup for that reason (§4).
 */
import { randomBytes, createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';

import type { ServiceScope } from '../client.js';
import { downloadTokens } from '../schema/index.js';

export type DownloadTokenRow = typeof downloadTokens.$inferSelect;

/** 7 days: long enough for a buyer to come back across devices, short enough to bound exposure. */
export const DOWNLOAD_TOKEN_TTL_MS_DEFAULT = 7 * 24 * 60 * 60 * 1000;
/** A handful of redemptions - multiple devices / re-downloads - not unbounded reuse of a leak. */
export const DOWNLOAD_TOKEN_MAX_USES_DEFAULT = 5;

export interface MintDownloadTokenInput {
  entitlementId: string;
  expiresAt?: Date | undefined;
  maxUses?: number | undefined;
  /** Injected for tests. */
  clock?: (() => Date) | undefined;
}

export interface MintedDownloadToken {
  row: DownloadTokenRow;
  /** The bearer secret. Hand it to the caller once (an e-mail body, a page response) and forget it. */
  rawToken: string;
}

function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

async function mint(
  scope: ServiceScope,
  storeId: string,
  input: MintDownloadTokenInput,
): Promise<MintedDownloadToken> {
  const now = (input.clock ?? (() => new Date()))();
  const rawToken = randomBytes(32).toString('hex');
  const rows = await scope.tx
    .insert(downloadTokens)
    .values({
      storeId,
      entitlementId: input.entitlementId,
      tokenHash: hashToken(rawToken),
      expiresAt: input.expiresAt ?? new Date(now.getTime() + DOWNLOAD_TOKEN_TTL_MS_DEFAULT),
      maxUses: input.maxUses ?? DOWNLOAD_TOKEN_MAX_USES_DEFAULT,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('download_tokens insert returned no row');
  return { row, rawToken };
}

/**
 * Resolve a bearer token to its row, or `null` for ANY failure reason - unknown, expired or
 * exhausted (docs/M4_DESIGN.md §5: a download token is a bearer capability, and the route answers
 * the same 404 regardless of which of these it was). `token_hash` is GLOBALLY unique, so this
 * needs no store scope - the token alone resolves its own store (`row.storeId`), the same way
 * webhook ingress discovers `storeId` from the payment attempt it looks up rather than the URL.
 */
async function getUsableByToken(
  scope: ServiceScope,
  rawToken: string,
  now: Date = new Date(),
): Promise<DownloadTokenRow | null> {
  const rows = await scope.tx
    .select()
    .from(downloadTokens)
    .where(eq(downloadTokens.tokenHash, hashToken(rawToken)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.expiresAt.getTime() <= now.getTime()) return null;
  if (row.useCount >= row.maxUses) return null;
  return row;
}

/**
 * Record one redemption. The `WHERE use_count < max_uses` clause is the actual single-use
 * enforcement under concurrent requests for the same token, not the caller's prior read (docs/
 * M4_DESIGN.md §5 step 4): returns `false` if another concurrent request already exhausted it.
 */
async function recordUse(
  scope: ServiceScope,
  storeId: string,
  tokenId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const updated = await scope.tx
    .update(downloadTokens)
    .set({ useCount: sql`${downloadTokens.useCount} + 1`, lastUsedAt: now })
    .where(
      and(
        eq(downloadTokens.storeId, storeId),
        eq(downloadTokens.id, tokenId),
        sql`${downloadTokens.useCount} < ${downloadTokens.maxUses}`,
      ),
    )
    .returning({ id: downloadTokens.id });
  return updated.length > 0;
}

export const downloadTokensRepository = {
  mint,
  getUsableByToken,
  recordUse,
} as const;
