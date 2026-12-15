/**
 * Live `s3` driver test against an S3-compatible endpoint - MinIO locally (M2 design §2.6,
 * ADR-0012 decision 4), the same code path R2 takes in production.
 *
 * SKIPPED, not failed, unless `STORAGE_TEST_S3_ENDPOINT` is set, so `pnpm test` passes on a machine
 * with no object storage. To run it:
 *
 * ```bash
 * docker compose -f infra/docker-compose.yml --profile storage up -d   # dev-only creds, loopback
 * STORAGE_TEST_S3_ENDPOINT=http://127.0.0.1:9000 \
 * STORAGE_TEST_S3_ACCESS_KEY_ID=... STORAGE_TEST_S3_SECRET_ACCESS_KEY=... \
 *   pnpm --filter @veilcommerce/storage test
 * ```
 *
 * The credentials come from the environment only: never hard-code one here, this repository is public.
 *
 * The byte ceiling is proved here end to end: `content-length` rides in the presign's signed headers
 * with the exact declared size, so the endpoint - not a later `complete` - refuses any other body
 * length and stores nothing.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createS3Storage } from './drivers/s3.js';
import { buildAssetObjectKey } from './keys.js';
import { isStorageError } from './port.js';
import type { StoragePort } from './port.js';
import { sha256Hex, signRequestHeaders } from './sigv4.js';
import type { SigV4Credentials } from './sigv4.js';
import { collectStream } from './stream.js';

const endpoint = process.env['STORAGE_TEST_S3_ENDPOINT'];
const bucket = process.env['STORAGE_TEST_S3_BUCKET'] ?? 'veilcommerce-test';
const accessKeyId = process.env['STORAGE_TEST_S3_ACCESS_KEY_ID'] ?? 'minioadmin';
const secretAccessKey = process.env['STORAGE_TEST_S3_SECRET_ACCESS_KEY'] ?? 'minioadmin';
const region = process.env['STORAGE_TEST_S3_REGION'] ?? 'us-east-1';

const PDF = new Uint8Array([...Buffer.from('%PDF-1.7\nveilcommerce integration fixture\n%%EOF\n')]);

describe.skipIf(endpoint === undefined || endpoint === '')('s3 driver against MinIO', () => {
  const credentials: SigV4Credentials = {
    accessKeyId,
    secretAccessKey,
    region,
    service: 's3',
  };
  const key = buildAssetObjectKey({
    storeId: randomUUID(),
    productId: randomUUID(),
    assetId: randomUUID(),
    version: 1,
    fileName: 'integration fixture.pdf',
  });
  let storage: StoragePort;

  async function ensureBucket(): Promise<void> {
    const url = `${(endpoint as string).replace(/\/+$/, '')}/${bucket}`;
    const signed = signRequestHeaders({ method: 'PUT', url, credentials });
    const response = await fetch(url, { method: 'PUT', headers: { ...signed.headers } });
    // 409 BucketAlreadyOwnedByYou is the expected answer on a re-run.
    if (!response.ok && response.status !== 409) {
      throw new Error(`could not create the test bucket: ${response.status}`);
    }
  }

  beforeAll(async () => {
    await ensureBucket();
    storage = createS3Storage({
      driver: 's3',
      appEnv: 'test',
      endpoint: endpoint as string,
      bucket,
      accessKeyId,
      secretAccessKey,
      region,
      maxAssetBytes: 1_024,
    });
  });

  afterAll(async () => {
    if (storage !== undefined) await storage.delete(key).catch(() => undefined);
  });

  it('presigns a PUT the endpoint accepts, then heads, reads and deletes the object', async () => {
    const intent = await storage.createUploadIntent({
      key,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
      expiresInSeconds: 300,
    });

    const put = await fetch(intent.url, {
      method: intent.method,
      headers: { ...intent.headers },
      body: PDF,
    });
    expect(put.status, await put.text()).toBe(200);

    expect(await storage.head(key)).toEqual({
      sizeBytes: PDF.byteLength,
      contentType: 'application/pdf',
    });
    expect(await collectStream(await storage.read(key), 10_000)).toEqual(PDF);

    await storage.delete(key);
    expect(await storage.head(key)).toBeNull();
    await expect(storage.read(key)).rejects.toSatisfy((error) =>
      isStorageError(error, 'object_not_found'),
    );
  });

  it('refuses a PUT whose content-type differs from the signed one', async () => {
    const intent = await storage.createUploadIntent({
      key,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    const put = await fetch(intent.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/zip' },
      body: PDF,
    });
    expect(put.ok).toBe(false);
    expect(await storage.head(key)).toBeNull();
  });

  it('refuses a presigned URL after it expires', async () => {
    const intent = await storage.createUploadIntent({
      key,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
      // Already expired by the time the request is made.
      expiresInSeconds: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const put = await fetch(intent.url, {
      method: 'PUT',
      headers: { ...intent.headers },
      body: PDF,
    });
    expect(put.ok).toBe(false);
  });

  it('enforces the byte ceiling at the edge: N bytes stores, N+1 is refused and stores nothing', async () => {
    // `content-length` is in the signed headers with the exact declared size, so the endpoint
    // recomputes the signature over the length it actually received. The cost case this closes:
    // without it, a holder of a valid intent could PUT gigabytes and we would only find out at
    // `complete`, after the bytes were stored and the egress billed (plan §13: free tiers only).
    const exact = await storage.createUploadIntent({
      key,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    const accepted = await fetch(exact.url, {
      method: 'PUT',
      headers: { ...exact.headers },
      body: PDF,
    });
    expect(accepted.status, await accepted.text()).toBe(200);
    expect(await storage.head(key)).toEqual({
      sizeBytes: PDF.byteLength,
      contentType: 'application/pdf',
    });
    await storage.delete(key);
    expect(await storage.head(key)).toBeNull();

    const oneByteOver = new Uint8Array(PDF.byteLength + 1);
    oneByteOver.set(PDF, 0);
    const refused = await storage.createUploadIntent({
      key,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    const rejected = await fetch(refused.url, {
      method: 'PUT',
      headers: { ...refused.headers },
      body: oneByteOver,
    });
    expect(rejected.ok).toBe(false);
    // Nothing was stored, so nothing has to be deleted and no egress was spent reading it back.
    expect(await storage.head(key)).toBeNull();
  });

  it('refuses a body SHORTER than the signed content-length too', async () => {
    const intent = await storage.createUploadIntent({
      key,
      contentType: 'application/pdf',
      sizeBytes: PDF.byteLength,
    });
    const put = await fetch(intent.url, {
      method: 'PUT',
      headers: { ...intent.headers },
      body: PDF.subarray(0, PDF.byteLength - 1),
    });
    expect(put.ok).toBe(false);
    expect(await storage.head(key)).toBeNull();
  });

  it('refuses a body far over the ceiling without storing it', async () => {
    // The whole point of the edge check: 64 KiB against a 1 KiB port ceiling never lands.
    const oversized = new Uint8Array(65_536);
    oversized.set([...Buffer.from('%PDF-')], 0);
    const intent = await storage.createUploadIntent({
      key,
      contentType: 'application/pdf',
      sizeBytes: 1_024,
    });
    const put = await fetch(intent.url, {
      method: 'PUT',
      headers: { ...intent.headers },
      body: oversized,
    });
    expect(put.ok).toBe(false);
    expect(await storage.head(key)).toBeNull();
  });

  it('still aborts a read past maxAssetBytes, the second line of defence', async () => {
    // Defence in depth: `complete` re-checks the stored size because the edge check only covers what
    // this driver signed. An object of the declared size still streams; one over the port ceiling
    // (which an older intent, a larger ceiling or an out-of-band write could leave behind) does not.
    const big = new Uint8Array(2_048);
    big.set([...Buffer.from('%PDF-')], 0);
    const signed = signRequestHeaders({
      method: 'PUT',
      url: `${(endpoint as string).replace(/\/+$/, '')}/${bucket}/${key}`,
      credentials,
      payloadHash: sha256Hex(big),
      headers: { 'content-type': 'application/pdf' },
    });
    const put = await fetch(`${(endpoint as string).replace(/\/+$/, '')}/${bucket}/${key}`, {
      method: 'PUT',
      headers: { ...signed.headers },
      body: big,
    });
    expect(put.status, await put.text()).toBe(200);

    const head = await storage.head(key);
    expect(head?.sizeBytes).toBe(2_048);
    expect(head?.sizeBytes).toBeGreaterThan(1_024);
    await expect(collectStream(await storage.read(key), 10_000)).rejects.toSatisfy((error) =>
      isStorageError(error, 'object_too_large'),
    );

    await storage.delete(key);
  });

  it('refuses an intent whose declared size already exceeds the ceiling', async () => {
    await expect(
      storage.createUploadIntent({
        key,
        contentType: 'application/pdf',
        sizeBytes: 4_096,
      }),
    ).rejects.toSatisfy((error) => isStorageError(error, 'object_too_large'));
  });
});
