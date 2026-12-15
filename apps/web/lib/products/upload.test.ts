import { ASSET_CONTENT_TYPES, MAX_ASSET_BYTES } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import { QUARANTINE_REASON_MESSAGES } from './assets';
import {
  ASSET_ACCEPT_ATTRIBUTE,
  CONTENT_TYPE_NOT_ALLOWED_MESSAGE,
  assetCompletePath,
  assetUploadIntentPath,
  checkUploadSize,
  checkUploadSizeAgainstHardCap,
  contentTypeForFile,
  uploadFailureMessage,
  uploadNetworkMessage,
} from './upload';

const STORE_ID = '0b5f8a1e-6b1d-4a3a-9f3a-0d2b6c7e8f90';
const PRODUCT_ID = '7c6f4e2a-1234-4b56-8def-0a1b2c3d4e5f';
const ASSET_ID = 'aa11bb22-cc33-4d44-8e55-ff6677889900';

describe('contentTypeForFile', () => {
  it('declares a type from the extension', () => {
    expect(contentTypeForFile({ name: 'guide.pdf' })).toEqual({
      ok: true,
      contentType: 'application/pdf',
    });
    expect(contentTypeForFile({ name: 'NOTES.MD' })).toEqual({
      ok: true,
      contentType: 'text/markdown',
    });
    expect(contentTypeForFile({ name: 'cover.JPG' })).toEqual({
      ok: true,
      contentType: 'image/jpeg',
    });
  });

  it('prefers the extension over a browser type that is not in the allowlist', () => {
    // Windows reports `application/x-zip-compressed` for a .zip.
    expect(
      contentTypeForFile({ name: 'bundle.zip', type: 'application/x-zip-compressed' }),
    ).toEqual({ ok: true, contentType: 'application/zip' });
  });

  it('falls back to an allowed browser type when the name has no useful extension', () => {
    expect(contentTypeForFile({ name: 'guide', type: 'application/pdf' })).toEqual({
      ok: true,
      contentType: 'application/pdf',
    });
    expect(contentTypeForFile({ name: 'guide', type: ' APPLICATION/PDF ' })).toEqual({
      ok: true,
      contentType: 'application/pdf',
    });
  });

  it('refuses a type that is not on the allowlist', () => {
    for (const file of [
      { name: 'payload.exe', type: 'application/x-msdownload' },
      { name: 'sheet.xlsx' },
      { name: 'noextension', type: '' },
      { name: '' },
      { name: 'parameterised.bin', type: 'application/pdf; charset=utf-8' },
    ]) {
      expect(contentTypeForFile(file)).toEqual({
        ok: false,
        message: CONTENT_TYPE_NOT_ALLOWED_MESSAGE,
      });
    }
  });

  it('only ever declares a type the shared allowlist contains', () => {
    for (const name of [
      'a.pdf',
      'a.zip',
      'a.epub',
      'a.png',
      'a.jpeg',
      'a.mp3',
      'a.mp4',
      'a.txt',
      'a.md',
    ]) {
      const result = contentTypeForFile({ name });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(ASSET_CONTENT_TYPES).toContain(result.contentType);
      expect(ASSET_ACCEPT_ATTRIBUTE).toContain(result.contentType);
    }
  });
});

describe('checkUploadSize', () => {
  it('accepts a file inside the ceiling', () => {
    expect(checkUploadSize(1024, 1_048_576)).toEqual({ ok: true });
    expect(checkUploadSize(1_048_576, 1_048_576)).toEqual({ ok: true });
  });

  it('refuses a file over the intent ceiling and names both sizes', () => {
    const result = checkUploadSize(2_097_152, 1_048_576);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('2 MiB');
    expect(result.message).toContain('1 MiB');
  });

  it('refuses an empty file: there is no signature to verify', () => {
    const result = checkUploadSize(0, 1_048_576);
    expect(result.ok).toBe(false);
  });

  it('refuses an unreadable size', () => {
    expect(checkUploadSize(Number.NaN, 1_048_576).ok).toBe(false);
    expect(checkUploadSize(-1, 1_048_576).ok).toBe(false);
  });

  it('applies the shared hard cap before any round trip', () => {
    expect(checkUploadSizeAgainstHardCap(MAX_ASSET_BYTES).ok).toBe(true);
    expect(checkUploadSizeAgainstHardCap(MAX_ASSET_BYTES + 1).ok).toBe(false);
  });
});

describe('API paths', () => {
  it('are API-root paths, never /api/... (apiUrl adds that prefix)', () => {
    expect(assetUploadIntentPath(STORE_ID, PRODUCT_ID)).toBe(
      `/v1/stores/${STORE_ID}/products/${PRODUCT_ID}/assets/upload-intent`,
    );
    expect(assetCompletePath(STORE_ID, PRODUCT_ID, ASSET_ID)).toBe(
      `/v1/stores/${STORE_ID}/products/${PRODUCT_ID}/assets/${ASSET_ID}/complete`,
    );
    expect(assetUploadIntentPath(STORE_ID, PRODUCT_ID).startsWith('/api')).toBe(false);
  });

  it('percent-encodes every segment', () => {
    expect(assetCompletePath('a/b', 'c/d', 'e/f')).toBe(
      '/v1/stores/a%2Fb/products/c%2Fd/assets/e%2Ff/complete',
    );
  });
});

describe('uploadFailureMessage', () => {
  it('translates the 422 quarantine verdict word for word with the asset panel', () => {
    for (const [reason, message] of Object.entries(QUARANTINE_REASON_MESSAGES)) {
      expect(
        uploadFailureMessage('complete', 422, { code: 'UNPROCESSABLE', details: { reason } }),
      ).toBe(message);
    }
  });

  it('falls back readably for a 422 with no reason', () => {
    const message = uploadFailureMessage('complete', 422, { code: 'UNPROCESSABLE' });
    expect(message).toContain('failed verification');
  });

  it('names the ceiling on a 413', () => {
    expect(
      uploadFailureMessage('intent', 413, {
        code: 'PAYLOAD_TOO_LARGE',
        details: { maxBytes: 1_048_576 },
      }),
    ).toContain('1 MiB');
    expect(uploadFailureMessage('intent', 413, { code: 'PAYLOAD_TOO_LARGE' })).toContain(
      'larger than this deployment accepts',
    );
  });

  it('explains the manager-role refusal', () => {
    expect(
      uploadFailureMessage('intent', 403, {
        code: 'FORBIDDEN',
        details: { reason: 'manager_role_required', role: 'member' },
      }),
    ).toContain('owner or admin');
  });

  it('explains an expired session, a missing product and a rate limit', () => {
    expect(uploadFailureMessage('intent', 401, { code: 'UNAUTHORIZED' })).toContain('session');
    expect(uploadFailureMessage('intent', 404, { code: 'NOT_FOUND' })).toContain(
      'no longer visible',
    );
    expect(uploadFailureMessage('intent', 429, { code: 'RATE_LIMITED' })).toContain(
      'Wait a minute',
    );
  });

  it('explains unconfigured storage rather than leaking configuration', () => {
    const message = uploadFailureMessage('intent', 503, {
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'file storage is not configured (STORAGE_DRIVER="s3"): R2_BUCKET is required',
      details: { reason: 'storage_not_configured', driver: 's3' },
    });
    expect(message).toBe(
      'File storage is not configured for this deployment, so uploads are unavailable.',
    );
    expect(message).not.toContain('R2_BUCKET');
    expect(message).not.toContain('STORAGE_DRIVER');
  });

  it('distinguishes a 409 with no bytes from a replayed completion', () => {
    expect(
      uploadFailureMessage('complete', 409, {
        code: 'INVALID_STATE_TRANSITION',
        details: { reason: 'object_missing' },
      }),
    ).toContain('did not reach storage');
    expect(
      uploadFailureMessage('complete', 409, {
        code: 'INVALID_STATE_TRANSITION',
        details: { from: 'verified', to: 'verified' },
      }),
    ).toContain('already finished');
  });

  it('reports a failed transfer with the status of the storage endpoint', () => {
    expect(uploadFailureMessage('transfer', 400)).toBe(
      'The file could not be transferred to storage (status 400). Try again.',
    );
  });

  it('names the request id when the API gave one, and never throws on a junk envelope', () => {
    expect(uploadFailureMessage('intent', 500, { code: 'INTERNAL', requestId: 'req-7' })).toContain(
      'request req-7',
    );
    expect(uploadFailureMessage('complete', 500, { details: 'not-an-object' })).toContain(
      'status 500',
    );
    expect(uploadFailureMessage('intent', 500)).toContain('status 500');
  });

  it('never returns an empty string', () => {
    for (const status of [401, 403, 404, 409, 413, 422, 429, 500, 503]) {
      for (const stage of ['intent', 'transfer', 'complete'] as const) {
        expect(uploadFailureMessage(stage, status).length).toBeGreaterThan(10);
      }
    }
  });
});

describe('uploadNetworkMessage', () => {
  it('has wording for a transfer and for the API calls', () => {
    expect(uploadNetworkMessage('transfer')).toContain('could not be sent');
    expect(uploadNetworkMessage('intent')).toContain('could not be reached');
  });
});
