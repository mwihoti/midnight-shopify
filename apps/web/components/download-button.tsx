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
 * message this app already shows for other 404s, instead of a raw JSON document taking over the tab.
 */
export function DownloadButton({ token }: DownloadButtonProps) {
  const [state, setState] = useState<DownloadState>('idle');
  const [error, setError] = useState<string | undefined>(undefined);

  async function onDownload() {
    setState('loading');
    setError(undefined);

    let response: Response;
    try {
      response = await fetch(apiUrl(`/v1/public/downloads/${encodeURIComponent(token)}`), {
        method: 'GET',
        credentials: 'same-origin',
      });
    } catch {
      setError(GENERIC_NETWORK_MESSAGE);
      setState('error');
      return;
    }

    if (!response.ok) {
      setError(DOWNLOAD_LINK_INVALID_MESSAGE);
      setState('error');
      return;
    }

    const fileName = fileNameFromContentDisposition(response.headers.get('content-disposition'));
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = fileName ?? 'download';
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Give the browser a moment to pick up the object URL before it is revoked.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);

    setState('done');
  }

  return (
    <div className="space-y-4" data-slot="download-button">
      {state === 'error' && error !== undefined ? (
        <Alert variant="destructive" data-testid="download-error">
          <AlertTitle>This link does not work</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {state === 'done' ? (
        <Alert variant="success" data-testid="download-done">
          <AlertTitle>Download started</AlertTitle>
          <AlertDescription>
            If nothing happened, your browser may have blocked it — press the button again.
          </AlertDescription>
        </Alert>
      ) : null}
      <Button
        type="button"
        onClick={onDownload}
        disabled={state === 'loading'}
        data-testid="download-button"
      >
        {state === 'loading' ? 'Downloading…' : 'Download file'}
      </Button>
    </div>
  );
}
