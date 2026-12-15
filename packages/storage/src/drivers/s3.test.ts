/**
 * Unit tests for the `s3` driver against a stub `fetch`. The live checks (real presigned PUT, real
 * `head`/`read`/`delete`, a PUT over the ceiling) are in `src/s3.integration.test.ts` against MinIO.
 */
import { createHash, createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { isStorageError } from '../port.js';
import type { S3StorageOptions } from '../port.js';
import { collectStream } from '../stream.js';

import { createS3Storage } from './s3.js';

const KEY = 'stores/store-1/products/product-1/assets/asset-1/v1/planner.pdf';

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
}

function stubFetch(responses: readonly Response[]): {
  fetchImpl: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  let index = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[name.toLowerCase()] = value;
    }
    calls.push({ url: String(input), method: init?.method ?? 'GET', headers });
    const response = responses[index];
    index += 1;
    if (response === undefined) throw new Error('stub fetch ran out of responses');
    return response;
  };
  return { fetchImpl, calls };
}

function options(overrides: Partial<S3StorageOptions> = {}): S3StorageOptions {
  return {
    driver: 's3',
    appEnv: 'production',
    endpoint: 'https://account.r2.cloudflarestorage.com',
    bucket: 'veilcommerce-assets',
    accessKeyId: 'PLACEHOLDER_R2_ACCESS_KEY_ID',
    secretAccessKey: 'PLACEHOLDER_R2_SECRET_ACCESS_KEY',
    region: 'auto',
    clock: () => new Date('2026-12-14T12:00:00Z'),
    ...overrides,
  };
}

describe('s3 driver configuration', () => {
  it('is the only durable driver', () => {
    const storage = createS3Storage(options({ fetchImpl: stubFetch([]).fetchImpl }));
    expect(storage.driver).toBe('s3');
    expect(storage.durable).toBe(true);
  });

  it('names the missing variable when a credential is absent', () => {
    const missing: ReadonlyArray<readonly [keyof S3StorageOptions, string]> = [
      ['endpoint', 'R2_ENDPOINT'],
      ['bucket', 'R2_BUCKET'],
      ['accessKeyId', 'R2_ACCESS_KEY_ID'],
      ['secretAccessKey', 'R2_SECRET_ACCESS_KEY'],
    ];
    for (const [field, variable] of missing) {
      try {
        createS3Storage(options({ [field]: '' }));
        expect.unreachable(`expected ${variable} to be required`);
      } catch (error) {
        expect(isStorageError(error, 'not_configured'), variable).toBe(true);
        expect((error as Error).message, variable).toContain(variable);
      }
    }
  });

  it('refuses an endpoint that is not an http(s) URL', () => {
    for (const endpoint of ['not-a-url', 'ftp://example.com', 's3://bucket']) {
      expect(() => createS3Storage(options({ endpoint })), endpoint).toThrowError(/R2_ENDPOINT/);
    }
  });
});

describe('s3 createUploadIntent', () => {
  it('presigns a PUT at the path-style object URL', async () => {
    const storage = createS3Storage(options({ fetchImpl: stubFetch([]).fetchImpl }));
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: 1024,
      expiresInSeconds: 900,
    });
    const url = new URL(intent.url);
    expect(intent.method).toBe('PUT');
    expect(url.origin).toBe('https://account.r2.cloudflarestorage.com');
    expect(url.pathname).toBe(`/veilcommerce-assets/${KEY}`);
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(intent.headers).toEqual({ 'content-type': 'application/pdf' });
    expect(intent.expiresAt.toISOString()).toBe('2026-12-14T12:15:00.000Z');
    expect(intent.maxBytes).toBe(52_428_800);
  });

  it('clamps the ceiling to MAX_ASSET_BYTES and refuses a larger declared size', async () => {
    const storage = createS3Storage(options({ maxAssetBytes: 2048 }));
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: 1,
      maxBytes: 1_000_000,
    });
    expect(intent.maxBytes).toBe(2048);
    await expect(
      storage.createUploadIntent({ key: KEY, contentType: 'application/pdf', sizeBytes: 2049 }),
    ).rejects.toSatisfy((error) => isStorageError(error, 'object_too_large'));
  });

  it('caps the presign window at seven days', async () => {
    const storage = createS3Storage(options());
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: 1,
      expiresInSeconds: 999_999_999,
    });
    expect(new URL(intent.url).searchParams.get('X-Amz-Expires')).toBe('604800');
  });

  it('refuses an unsafe key before signing anything', async () => {
    const storage = createS3Storage(options());
    await expect(
      storage.createUploadIntent({ key: '../escape', contentType: 'text/plain', sizeBytes: 1 }),
    ).rejects.toSatisfy((error) => isStorageError(error, 'invalid_key'));
  });
});

/**
 * The byte ceiling at the edge. `content-length` is signed with the exact declared size, so a body of
 * any other length fails signature verification at the endpoint and nothing is stored.
 *
 * The oracle below re-derives the canonical request, the string to sign and the signature from first
 * principles with `node:crypto`, deliberately WITHOUT importing `sigv4.ts`, so this is an independent
 * check of the construction rather than a restatement of it. The signature is also hard-coded, so a
 * future change to either side cannot silently alter what a presigned PUT authorises.
 */
describe('s3 createUploadIntent - signed content-length', () => {
  const EXPECTED_CANONICAL_REQUEST = [
    'PUT',
    `/veilcommerce-assets/${KEY}`,
    'X-Amz-Algorithm=AWS4-HMAC-SHA256' +
      '&X-Amz-Credential=PLACEHOLDER_R2_ACCESS_KEY_ID%2F20261214%2Fauto%2Fs3%2Faws4_request' +
      '&X-Amz-Date=20261214T120000Z' +
      '&X-Amz-Expires=900' +
      '&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost',
    'content-length:1024',
    'content-type:application/pdf',
    'host:account.r2.cloudflarestorage.com',
    '',
    'content-length;content-type;host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const EXPECTED_SIGNATURE = '3a627cfdc1648399b41fffebe0a810b0c1e95591b7df22a28eb1703033d84d06';

  function oracleSignature(canonicalRequest: string): string {
    const hmac = (key: Uint8Array | string, data: string): Buffer =>
      createHmac('sha256', key).update(data, 'utf8').digest();
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      '20261214T120000Z',
      '20261214/auto/s3/aws4_request',
      createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n');
    let key = hmac('AWS4PLACEHOLDER_R2_SECRET_ACCESS_KEY', '20261214');
    for (const step of ['auto', 's3', 'aws4_request']) key = hmac(key, step);
    return hmac(key, stringToSign).toString('hex');
  }

  async function presign(
    overrides: { sizeBytes?: number; contentType?: string } = {},
  ): Promise<URL> {
    const storage = createS3Storage(options());
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: overrides.contentType ?? 'application/pdf',
      sizeBytes: overrides.sizeBytes ?? 1024,
      expiresInSeconds: 900,
    });
    return new URL(intent.url);
  }

  it('matches an independently derived canonical request and signature', async () => {
    expect(oracleSignature(EXPECTED_CANONICAL_REQUEST)).toBe(EXPECTED_SIGNATURE);
    expect((await presign()).searchParams.get('X-Amz-Signature')).toBe(EXPECTED_SIGNATURE);
  });

  it('produces exactly the pinned URL for a fixed key, size, date and credential', async () => {
    expect((await presign()).toString()).toBe(
      `https://account.r2.cloudflarestorage.com/veilcommerce-assets/${KEY}` +
        '?X-Amz-Algorithm=AWS4-HMAC-SHA256' +
        '&X-Amz-Credential=PLACEHOLDER_R2_ACCESS_KEY_ID%2F20261214%2Fauto%2Fs3%2Faws4_request' +
        '&X-Amz-Date=20261214T120000Z' +
        '&X-Amz-Expires=900' +
        '&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost' +
        `&X-Amz-Signature=${EXPECTED_SIGNATURE}`,
    );
  });

  it('changes the signature when the declared size changes by a single byte', async () => {
    const [exact, oneMore] = await Promise.all([
      presign({ sizeBytes: 1024 }),
      presign({ sizeBytes: 1025 }),
    ]);
    expect(oneMore.searchParams.get('X-Amz-Signature')).not.toBe(
      exact.searchParams.get('X-Amz-Signature'),
    );
    // Same URL otherwise: only the signature distinguishes them, so an attacker cannot tell which
    // length an intent was signed for from the URL and cannot re-point it at another size.
    oneMore.searchParams.delete('X-Amz-Signature');
    exact.searchParams.delete('X-Amz-Signature');
    expect(oneMore.toString()).toBe(exact.toString());
  });

  it('signs a zero-byte declaration as content-length:0 rather than omitting the header', async () => {
    const url = await presign({ sizeBytes: 0 });
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(url.searchParams.get('X-Amz-Signature')).not.toBe(EXPECTED_SIGNATURE);
  });

  it('does not hand content-length back to the browser, which cannot set it', async () => {
    const storage = createS3Storage(options());
    const intent = await storage.createUploadIntent({
      key: KEY,
      contentType: 'application/pdf',
      sizeBytes: 1024,
    });
    expect(Object.keys(intent.headers)).toEqual(['content-type']);
  });
});

describe('s3 head', () => {
  it('signs the request and parses size and type', async () => {
    const { fetchImpl, calls } = stubFetch([
      new Response(null, {
        status: 200,
        headers: { 'content-length': '2048', 'content-type': 'application/pdf' },
      }),
    ]);
    const storage = createS3Storage(options({ fetchImpl }));
    expect(await storage.head(KEY)).toEqual({ sizeBytes: 2048, contentType: 'application/pdf' });
    expect(calls[0]?.method).toBe('HEAD');
    expect(calls[0]?.headers['authorization']).toMatch(
      /^AWS4-HMAC-SHA256 Credential=PLACEHOLDER_R2_ACCESS_KEY_ID\/20261214\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    expect(calls[0]?.headers['x-amz-date']).toBe('20261214T120000Z');
  });

  it('returns null for a missing object', async () => {
    const { fetchImpl } = stubFetch([new Response(null, { status: 404 })]);
    const storage = createS3Storage(options({ fetchImpl }));
    expect(await storage.head(KEY)).toBeNull();
  });

  it('raises UPSTREAM_UNAVAILABLE for a credential or server failure', async () => {
    for (const status of [403, 500, 503]) {
      const { fetchImpl } = stubFetch([new Response(null, { status })]);
      const storage = createS3Storage(options({ fetchImpl }));
      await expect(storage.head(KEY), String(status)).rejects.toSatisfy((error) =>
        isStorageError(error, 'upstream_failed'),
      );
    }
  });

  it('raises rather than guessing when the endpoint sends no content-length', async () => {
    const { fetchImpl } = stubFetch([
      new Response(null, { status: 200, headers: { 'content-type': 'application/pdf' } }),
    ]);
    const storage = createS3Storage(options({ fetchImpl }));
    await expect(storage.head(KEY)).rejects.toThrowError(/content-length/);
  });

  it('turns a transport failure into a storage error that does not contain the key', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    const storage = createS3Storage(options({ fetchImpl }));
    try {
      await storage.head(KEY);
      expect.unreachable('expected a storage error');
    } catch (error) {
      expect(isStorageError(error, 'upstream_failed')).toBe(true);
      expect((error as Error).message).not.toContain('planner.pdf');
    }
  });
});

describe('s3 read', () => {
  it('streams the body', async () => {
    const body = new Uint8Array([...Buffer.from('%PDF-1.7\n')]);
    const { fetchImpl } = stubFetch([new Response(body, { status: 200 })]);
    const storage = createS3Storage(options({ fetchImpl }));
    expect(await collectStream(await storage.read(KEY), 1_000)).toEqual(body);
  });

  it('raises NOT_FOUND for a missing object', async () => {
    const { fetchImpl } = stubFetch([new Response(null, { status: 404 })]);
    const storage = createS3Storage(options({ fetchImpl }));
    await expect(storage.read(KEY)).rejects.toSatisfy((error) =>
      isStorageError(error, 'object_not_found'),
    );
  });

  it('aborts a body that exceeds MAX_ASSET_BYTES', async () => {
    const { fetchImpl } = stubFetch([new Response(new Uint8Array(64), { status: 200 })]);
    const storage = createS3Storage(options({ fetchImpl, maxAssetBytes: 16 }));
    await expect(collectStream(await storage.read(KEY), 1_000)).rejects.toSatisfy((error) =>
      isStorageError(error, 'object_too_large'),
    );
  });
});

describe('s3 delete', () => {
  it('accepts 204 and 404 and raises on anything else', async () => {
    for (const status of [204, 200, 404]) {
      const { fetchImpl, calls } = stubFetch([new Response(null, { status })]);
      const storage = createS3Storage(options({ fetchImpl }));
      await expect(storage.delete(KEY), String(status)).resolves.toBeUndefined();
      expect(calls[0]?.method).toBe('DELETE');
    }
    const { fetchImpl } = stubFetch([new Response(null, { status: 500 })]);
    const storage = createS3Storage(options({ fetchImpl }));
    await expect(storage.delete(KEY)).rejects.toThrowError(/DELETE returned 500/);
  });
});
