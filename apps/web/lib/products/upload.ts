/**
 * Every decision the browser upload component makes, as pure functions (M2 design §8.2).
 *
 * The flow is: pick a file -> POST `…/assets/upload-intent` -> check `file.size` against
 * `intent.maxBytes` -> PUT the bytes to `intent.url` with EXACTLY `intent.headers` -> POST
 * `…/assets/:assetId/complete` -> refresh. `components/asset-upload.tsx` is the thin React shell
 * around these; the rules live here because `apps/web`'s vitest runs with `environment: 'node'`
 * and has no DOM.
 *
 * Three constraints are load-bearing:
 *
 * 1. **The intent and complete calls stay same-origin**, through `apiUrl()` from `lib/api/client.ts`,
 *    because the API's CSRF guard refuses a cookie-bearing POST whose `Sec-Fetch-Site` is not
 *    `same-origin` (and the browser is what sets that header).
 * 2. **The PUT sends `intent.headers` and nothing else.** For the `fs`/`memory` drivers `intent.url`
 *    is the API's own dev sink; for `s3` it is a presigned R2 URL that SIGNED those headers, so an
 *    extra one is a signature mismatch. In particular `content-length` must never be set: it is a
 *    forbidden header name for `fetch`, the browser sets it from the body, and the endpoint refuses
 *    a body whose length does not match.
 * 3. **The server's quarantine reason is shown in plain language**, never a bare code and never an
 *    unhandled throw.
 *
 * Pure; unit tested in `upload.test.ts`.
 */
import { ASSET_CONTENT_TYPES, type AssetContentType, MAX_ASSET_BYTES } from '@veilcommerce/shared';

import { formatBytes, quarantineReasonMessage } from './assets';

/** Where the browser is in the flow; each stage has its own failure wording. */
export type UploadStage = 'intent' | 'transfer' | 'complete';

/** `accept` attribute of the file input: extensions AND media types, so pickers agree. */
export const ASSET_ACCEPT_ATTRIBUTE =
  '.pdf,.zip,.epub,.png,.jpg,.jpeg,.mp3,.mp4,.txt,.md,application/pdf,application/zip,application/epub+zip,image/png,image/jpeg,audio/mpeg,video/mp4,text/plain,text/markdown';

/** Human list of the nine accepted types (M2 design §3.5), for the field description. */
export const ASSET_TYPES_SENTENCE = 'PDF, ZIP, EPUB, PNG, JPEG, MP3, MP4, plain text or Markdown';

/**
 * Extension -> declared content type. Checked BEFORE the browser's own `file.type`, because
 * browsers disagree (Windows reports `application/x-zip-compressed` for a `.zip`, and usually
 * reports nothing at all for `.md`), while an extension is what the merchant actually chose.
 */
const EXTENSION_CONTENT_TYPES: Readonly<Record<string, AssetContentType>> = {
  pdf: 'application/pdf',
  zip: 'application/zip',
  epub: 'application/epub+zip',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
};

export const CONTENT_TYPE_NOT_ALLOWED_MESSAGE = `That file type is not accepted. Choose a ${ASSET_TYPES_SENTENCE} file.`;

export type ContentTypeResult =
  { ok: true; contentType: AssetContentType } | { ok: false; message: string };

function isAssetContentType(value: string): value is AssetContentType {
  return (ASSET_CONTENT_TYPES as readonly string[]).includes(value);
}

/**
 * The content type to DECLARE for a picked file. It is only a declaration: `complete` sniffs the
 * stored bytes server-side and quarantines the asset when the signature disagrees, which is what
 * stops a `.exe` renamed to `.pdf` — so guessing generously here is safe, and guessing wrongly is
 * caught.
 */
export function contentTypeForFile(file: { name: string; type?: string }): ContentTypeResult {
  const dot = file.name.lastIndexOf('.');
  const extension =
    dot === -1
      ? ''
      : file.name
          .slice(dot + 1)
          .trim()
          .toLowerCase();
  const byExtension = EXTENSION_CONTENT_TYPES[extension];
  if (byExtension !== undefined) return { ok: true, contentType: byExtension };

  const declared = (file.type ?? '').trim().toLowerCase();
  if (declared !== '' && isAssetContentType(declared)) {
    return { ok: true, contentType: declared };
  }
  return { ok: false, message: CONTENT_TYPE_NOT_ALLOWED_MESSAGE };
}

export type SizeCheck = { ok: true } | { ok: false; message: string };

/**
 * `file.size` against a ceiling, refused BEFORE any byte leaves the browser. Two ceilings apply in
 * turn: `MAX_ASSET_BYTES` (the shared hard cap) before the intent is even requested, and the
 * intent's own `maxBytes` before the PUT — which is lower whenever the bytes travel through the
 * development sink (1 MiB) instead of straight to R2 (50 MiB).
 */
export function checkUploadSize(sizeBytes: number, maxBytes: number): SizeCheck {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
    return { ok: false, message: 'That file could not be read.' };
  }
  if (sizeBytes === 0) {
    return { ok: false, message: 'That file is empty, so there is nothing to verify.' };
  }
  if (sizeBytes > maxBytes) {
    return {
      ok: false,
      message: `That file is ${formatBytes(sizeBytes)}; this deployment accepts at most ${formatBytes(maxBytes)}.`,
    };
  }
  return { ok: true };
}

/** The shared hard cap, applied before the intent request so an obvious refusal costs no round trip. */
export function checkUploadSizeAgainstHardCap(sizeBytes: number): SizeCheck {
  return checkUploadSize(sizeBytes, MAX_ASSET_BYTES);
}

// ---------------------------------------------------------------------------
// API paths (API-root paths; `apiUrl()` adds the same-origin `/api` prefix)
// ---------------------------------------------------------------------------

export function assetUploadIntentPath(storeId: string, productId: string): string {
  return `/v1/stores/${encodeURIComponent(storeId)}/products/${encodeURIComponent(productId)}/assets/upload-intent`;
}

export function assetCompletePath(storeId: string, productId: string, assetId: string): string {
  return `/v1/stores/${encodeURIComponent(storeId)}/products/${encodeURIComponent(productId)}/assets/${encodeURIComponent(assetId)}/complete`;
}

// ---------------------------------------------------------------------------
// Failure wording
// ---------------------------------------------------------------------------

/** The error envelope every API failure carries (`AppError` -> `{ code, message, requestId, details }`). */
export interface UploadApiError {
  code?: unknown;
  message?: unknown;
  requestId?: unknown;
  details?: unknown;
}

function detailsOf(error: UploadApiError): Record<string, unknown> {
  const details = error.details;
  return typeof details === 'object' && details !== null
    ? (details as Record<string, unknown>)
    : {};
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * One readable sentence for any failure of the three requests. Never a bare code, never an
 * internal detail, and never a silent throw: the component renders exactly this string.
 *
 * The 422 of `complete` is the quarantine verdict (M2 design §7.5) and carries
 * `details.reason`; that reason is translated by `quarantineReasonMessage`, which is also what the
 * asset panel shows for a stored `quarantine_reason`, so the two agree word for word.
 */
export function uploadFailureMessage(
  stage: UploadStage,
  status: number,
  error: UploadApiError = {},
): string {
  const details = detailsOf(error);
  const code = stringOf(error.code);
  const reason = stringOf(details['reason']);
  const requestId = stringOf(error.requestId);

  if (status === 401) {
    return 'Your session has expired. Sign in again and retry the upload.';
  }
  if (status === 403 && reason === 'manager_role_required') {
    return 'Only an owner or admin of the organisation can upload files to a product.';
  }
  if (status === 403) {
    return 'That upload was refused. Reload the page and try again.';
  }
  if (status === 404) {
    return 'This product is no longer visible to you.';
  }
  if (status === 413 || code === 'PAYLOAD_TOO_LARGE') {
    const maxBytes = numberOf(details['maxBytes']);
    return maxBytes === undefined
      ? 'That file is larger than this deployment accepts.'
      : `That file is larger than this deployment accepts (at most ${formatBytes(maxBytes)}).`;
  }
  if (status === 422) {
    return quarantineReasonMessage(reason ?? null);
  }
  if (status === 409) {
    return reason === 'object_missing'
      ? 'The file did not reach storage, so there was nothing to verify. Try the upload again.'
      : 'This upload was already finished or cancelled. Reload the page to see its current state.';
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    return 'Too many uploads in a row. Wait a minute and try again.';
  }
  if (status === 503 || code === 'UPSTREAM_UNAVAILABLE') {
    return 'File storage is not configured for this deployment, so uploads are unavailable.';
  }
  if (stage === 'transfer') {
    return `The file could not be transferred to storage (status ${status}). Try again.`;
  }
  const where = stage === 'intent' ? 'start' : 'finish';
  return requestId === undefined
    ? `The upload could not ${where} (status ${status}). Try again.`
    : `The upload could not ${where} (status ${status}, request ${requestId}). Try again.`;
}

/** Wording for a network failure, where there is no status at all. */
export function uploadNetworkMessage(stage: UploadStage): string {
  return stage === 'transfer'
    ? 'The file could not be sent. Check your connection and try again.'
    : 'The server could not be reached. Check your connection and try again.';
}
