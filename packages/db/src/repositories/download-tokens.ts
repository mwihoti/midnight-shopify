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
