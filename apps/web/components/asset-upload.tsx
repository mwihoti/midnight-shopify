'use client';

import { MAX_ASSET_BYTES } from '@veilcommerce/shared';
import { Alert, AlertDescription, AlertTitle, Button, FormField, Input } from '@veilcommerce/ui';
import { useRouter } from 'next/navigation';
import { type ChangeEvent, useRef, useState } from 'react';

import { apiUrl } from '@/lib/api/client';
import { formatBytes } from '@/lib/products/assets';
import {
  ASSET_ACCEPT_ATTRIBUTE,
  ASSET_TYPES_SENTENCE,
  type UploadStage,
  assetCompletePath,
  assetUploadIntentPath,
  checkUploadSize,
  checkUploadSizeAgainstHardCap,
  contentTypeForFile,
  uploadFailureMessage,
  uploadNetworkMessage,
} from '@/lib/products/upload';

/**
 * Browser upload island (M2 design §8.2). It is a client component and not a server action because
 * `formString(formData, name)` returns `''` for a `File`: a server action cannot read an upload,
 * and Next's server-action body limit (1 MB) would refuse a real product file anyway.
 *
 * The flow, in order:
 *
 *   1. pick a file; the type is resolved and the size checked against `MAX_ASSET_BYTES` locally,
 *      so an impossible upload costs no round trip;
 *   2. `POST …/assets/upload-intent` — allocates a version and a `pending` row, and returns
 *      `{ asset, intent }`;
 *   3. `file.size` against `intent.maxBytes` **before** any byte leaves the browser: that ceiling
 *      is 1 MiB through the development sink and up to 50 MiB straight to R2;
 *   4. `PUT intent.url` with EXACTLY `intent.headers` and the file as the body;
 *   5. `POST …/assets/:assetId/complete` — the server reads the stored bytes back, hashes them and
 *      sniffs the signature, then answers `verified` or quarantines the file with a reason;
 *   6. `router.refresh()` so the panel re-renders from the server.
 *
 * Three rules are load-bearing:
 *
 * - steps 2 and 5 go through `apiUrl()` so they stay **same-origin**; the API's CSRF guard refuses
 *   a cookie-bearing POST whose `Sec-Fetch-Site` the browser did not set to `same-origin`;
 * - step 4 sends `intent.headers` and **nothing else**. For `s3` those headers are part of a
 *   presigned signature, so an extra one breaks it; `content-length` in particular is a forbidden
 *   header name for `fetch` — the browser sets it from the body and the endpoint checks it;
 * - every failure is shown as the server's own reason in plain language
 *   (`uploadFailureMessage`), never as an unhandled throw.
 */

interface UploadIntentBody {
  method: 'PUT';
  url: string;
  headers: Record<string, string>;
  expiresAt: string;
  maxBytes: number;
}

interface UploadIntentResponse {
  asset: { id: string };
  intent: UploadIntentBody;
}

interface ApiErrorEnvelope {
  code?: unknown;
  message?: unknown;
  requestId?: unknown;
  details?: unknown;
}

type JsonResult<T> =
  | { ok: true; data: T }
  | { ok: false; network: true }
  | { ok: false; network: false; status: number; error: ApiErrorEnvelope };

/** Read `{ error: {...} }` out of a response without ever throwing on a non-JSON body. */
async function errorEnvelopeOf(response: Response): Promise<ApiErrorEnvelope> {
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && 'error' in body) {
      const error = (body as { error: unknown }).error;
      if (typeof error === 'object' && error !== null) return error as ApiErrorEnvelope;
    }
  } catch {
    // An HTML error page or an empty body: the status alone carries the meaning.
  }
  return {};
}

/** Same-origin POST to the API bridge. No body means no `content-type`, as the API expects. */
async function postApi<T>(path: string, body?: unknown): Promise<JsonResult<T>> {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      method: 'POST',
      credentials: 'same-origin',
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    return { ok: false, network: true };
  }
  if (!response.ok) {
    return {
      ok: false,
      network: false,
      status: response.status,
      error: await errorEnvelopeOf(response),
    };
  }
  try {
    return { ok: true, data: (await response.json()) as T };
  } catch {
    return { ok: false, network: false, status: response.status, error: {} };
  }
}

const STAGE_LABELS: Readonly<Record<UploadStage, string>> = {
  intent: 'Preparing the upload…',
  transfer: 'Sending the file…',
  complete: 'Verifying the file…',
};

export interface AssetUploadProps {
  storeId: string;
  productId: string;
}

export function AssetUpload({ storeId, productId }: AssetUploadProps) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [stage, setStage] = useState<UploadStage | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);

  const busy = stage !== null;

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    setError(undefined);
    setDone(undefined);
    setFile(event.target.files?.[0] ?? null);
  }

  function reset() {
    setFile(null);
    setStage(null);
    if (inputRef.current !== null) inputRef.current.value = '';
  }

  async function onUpload() {
    if (file === null || busy) return;
    setError(undefined);
    setDone(undefined);

    const type = contentTypeForFile(file);
    if (!type.ok) {
      setError(type.message);
      return;
    }
    const hardCap = checkUploadSizeAgainstHardCap(file.size);
    if (!hardCap.ok) {
      setError(hardCap.message);
      return;
    }

    // (2) Ask for an intent. This allocates a version and writes the `pending` row.
    setStage('intent');
    const issued = await postApi<UploadIntentResponse>(assetUploadIntentPath(storeId, productId), {
      fileName: file.name,
      contentType: type.contentType,
      sizeBytes: file.size,
    });
    if (!issued.ok) {
      setError(
        issued.network
          ? uploadNetworkMessage('intent')
          : uploadFailureMessage('intent', issued.status, issued.error),
      );
      setStage(null);
      return;
    }
    const { asset, intent } = issued.data;

    // (3) The driver's own ceiling, refused before a byte is sent.
    const sizeCheck = checkUploadSize(file.size, intent.maxBytes);
    if (!sizeCheck.ok) {
      setError(sizeCheck.message);
      setStage(null);
      return;
    }

    // (4) The bytes. Exactly `intent.headers`: never `content-length` (a forbidden header name for
    // `fetch`, signed by the presigned URL and set by the browser from the body).
    setStage('transfer');
    let transfer: Response;
    try {
      transfer = await fetch(intent.url, {
        method: intent.method,
        headers: intent.headers,
        body: file,
      });
    } catch {
      setError(uploadNetworkMessage('transfer'));
      setStage(null);
      return;
    }
    if (!transfer.ok) {
      setError(uploadFailureMessage('transfer', transfer.status, await errorEnvelopeOf(transfer)));
      setStage(null);
      return;
    }

    // (5) Verification happens entirely on the server; this only asks for the verdict.
    setStage('complete');
    const completed = await postApi<{ state: string }>(
      assetCompletePath(storeId, productId, asset.id),
    );
    if (!completed.ok) {
      setError(
        completed.network
          ? uploadNetworkMessage('complete')
          : uploadFailureMessage('complete', completed.status, completed.error),
      );
      setStage(null);
      // The server has already recorded the quarantine; refresh so the panel shows that row.
      router.refresh();
      return;
    }

    setDone(`${file.name} was verified and is ready to publish.`);
    reset();
    // (6) No `revalidatePath` anywhere in this app: a refresh re-renders the server component.
    router.refresh();
  }

  return (
    <div className="grid gap-4" data-slot="asset-upload" data-testid="asset-upload">
      {error !== undefined ? (
        <Alert variant="destructive" data-testid="asset-upload-error">
          <AlertTitle>The file was not accepted</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {done !== undefined ? (
        <Alert variant="success" data-testid="asset-upload-done">
          <AlertTitle>File verified</AlertTitle>
          <AlertDescription>{done}</AlertDescription>
        </Alert>
      ) : null}

      <FormField
        label="Add a file"
        htmlFor="product-file"
        description={`A ${ASSET_TYPES_SENTENCE} file, at most ${formatBytes(MAX_ASSET_BYTES)} (a local or preview deployment accepts less and says so before sending). Each upload becomes a new version.`}
      >
        <Input
          ref={inputRef}
          name="file"
          type="file"
          accept={ASSET_ACCEPT_ATTRIBUTE}
          disabled={busy}
          onChange={onFileChange}
        />
      </FormField>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={onUpload} disabled={file === null || busy}>
          {stage === null ? 'Upload file' : STAGE_LABELS[stage]}
        </Button>
        {file !== null && !busy ? (
          <span className="text-sm text-muted-foreground" data-testid="asset-upload-selection">
            {file.name} · {formatBytes(file.size)}
          </span>
        ) : null}
        {stage !== null ? (
          <span
            className="text-sm text-muted-foreground"
            role="status"
            data-testid="asset-upload-status"
          >
            {STAGE_LABELS[stage]} Do not close this page.
          </span>
        ) : null}
      </div>
    </div>
  );
}
