'use client';

import { Alert, AlertDescription, AlertTitle, Button } from '@veilcommerce/ui';
import { useState } from 'react';

import { apiUrl } from '@/lib/api/client';
import { DOWNLOAD_LINK_INVALID_MESSAGE } from '@/lib/downloads/routes';

export interface DownloadButtonProps {
  /** Already validated by `parseDownloadTokenParam`; never re-checked here. */
  token: string;
}

type DownloadState = 'idle' | 'loading' | 'error' | 'done';

const GENERIC_NETWORK_MESSAGE = 'The download could not be started (a network error). Try again.';

/** `attachment; filename="report.pdf"` -> `report.pdf`; `undefined` when the header is missing or unparsable. */
export function fileNameFromContentDisposition(header: string | null): string | undefined {
  if (header === null) return undefined;
  const match = /filename="((?:[^"\\]|\\.)*)"/.exec(header);
  if (!match?.[1]) return undefined;
  return match[1].replace(/\\(.)/g, '$1');
}

/**
 * The only click `/downloads/[token]` ever makes (M4 design §8). A real `GET` against the single-
 * use redemption route (`apps/api/src/routes/v1/downloads.ts`) happens ONLY when the buyer presses
 * this button — never on page load, and never retried automatically — because that route's own
 * `recordUse` increments the token's bounded `use_count` as part of the SAME transaction that
 * validates it: a page-load "is this link still good?" probe would silently spend one of the
 * token's five allowed uses before the buyer ever asked to download anything, and a few reloads of
 * this page would exhaust a perfectly valid link. Fetching the bytes ourselves (rather than a plain
 * `<a href>` to the API route) also means an expired/exhausted/unknown token's `404 {"error":...}`
 * JSON never replaces this page in the browser — it becomes the same kind of plain-language
