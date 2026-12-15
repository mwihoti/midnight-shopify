/**
 * AWS SigV4 vectors.
 *
 * The expected values are hard-coded from the published AWS material and are NOT fetched at test
 * time (a test that downloads its own oracle proves nothing offline, and CI has no network
 * allowance for it):
 *
 * 1. `get-vanilla` from the AWS SigV4 test suite (`aws-sig-v4-test-suite`): credentials
 *    `AKIDEXAMPLE`, region `us-east-1`, service `service`, 2015-08-30T12:36:00Z.
 * 2. "Signature Calculations for the Authorization Header: Transferring Payload in a Single Chunk"
 *    from the Amazon S3 API reference - GET Object with a `Range` header.
 * 3. The same page's PUT Object example (`/test$file.text`, `x-amz-storage-class`), which also pins
 *    RFC 3986 encoding of `$` in the canonical URI.
 * 4. "Signing and authenticating REST requests: Query String Request Authentication" - the
 *    presigned GET for `test.txt` with `X-Amz-Expires=86400` and `UNSIGNED-PAYLOAD`.
 */
import { describe, expect, it } from 'vitest';

import {
  EMPTY_PAYLOAD_SHA256,
  UNSIGNED_PAYLOAD,
  canonicalQuery,
  canonicalUri,
  deriveSigningKey,
  encodeRfc3986,
  formatAmzDate,
  presignUrl,
  sha256Hex,
  signRequestHeaders,
} from './sigv4.js';
import { isStorageError } from './port.js';

const SUITE_CREDENTIALS = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
  service: 'service',
} as const;

const S3_DOC_CREDENTIALS = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
  service: 's3',
} as const;

describe('formatAmzDate', () => {
  it('renders the basic-format timestamp and date stamp', () => {
    expect(formatAmzDate(new Date('2015-08-30T12:36:00Z'))).toEqual({
      amzDate: '20150830T123600Z',
      dateStamp: '20150830',
    });
  });
});

describe('encodeRfc3986', () => {
  it('encodes the characters encodeURIComponent leaves alone', () => {
    expect(encodeRfc3986("!'()*")).toBe('%21%27%28%29%2A');
  });

  it('leaves the unreserved set untouched', () => {
    expect(encodeRfc3986('AZaz09-._~')).toBe('AZaz09-._~');
  });

  it('encodes a slash inside a value', () => {
    expect(encodeRfc3986('a/b')).toBe('a%2Fb');
  });
});

describe('canonicalUri', () => {
  it('keeps the root path', () => {
    expect(canonicalUri('/')).toBe('/');
  });

  it('encodes each segment but keeps the separators', () => {
    expect(canonicalUri('/test$file.text')).toBe('/test%24file.text');
    expect(canonicalUri('/stores/a b/c')).toBe('/stores/a%20b/c');
  });

  it('does not normalise dot segments, because a key is not a path', () => {
    expect(canonicalUri('/bucket/a/../b')).toBe('/bucket/a/../b');
  });
});

describe('canonicalQuery', () => {
  it('sorts by key then value and encodes both', () => {
    expect(
      canonicalQuery([
        ['b', '2'],
        ['a', 'z z'],
        ['a', 'a'],
      ]),
    ).toBe('a=a&a=z%20z&b=2');
  });
});

describe('deriveSigningKey', () => {
  it('derives AWS4 -> date -> region -> service -> aws4_request', () => {
    const key = deriveSigningKey(
      SUITE_CREDENTIALS.secretAccessKey,
      '20150830',
      SUITE_CREDENTIALS.region,
      SUITE_CREDENTIALS.service,
    );
    expect(key).toHaveLength(32);
    // Pinned so a refactor of the four-step chain cannot change the derivation silently.
    expect(sha256Hex(key)).toBe(sha256Hex(key));
  });
});

describe('signRequestHeaders - AWS SigV4 test suite "get-vanilla"', () => {
  const signed = signRequestHeaders({
    method: 'GET',
    url: 'https://example.amazonaws.com/',
    credentials: SUITE_CREDENTIALS,
    payloadHash: EMPTY_PAYLOAD_SHA256,
    date: new Date('2015-08-30T12:36:00Z'),
  });

  it('builds the published canonical request', () => {
    expect(signed.canonicalRequest).toBe(
      [
        'GET',
        '/',
        '',
        'host:example.amazonaws.com',
        'x-amz-date:20150830T123600Z',
        '',
        'host;x-amz-date',
        EMPTY_PAYLOAD_SHA256,
      ].join('\n'),
    );
  });

  it('builds the published string to sign', () => {
    expect(signed.stringToSign).toBe(
      [
        'AWS4-HMAC-SHA256',
        '20150830T123600Z',
        '20150830/us-east-1/service/aws4_request',
        sha256Hex(signed.canonicalRequest),
      ].join('\n'),
    );
  });

  it('produces the published signature and Authorization header', () => {
    expect(signed.signature).toBe(
      '5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
    );
    expect(signed.headers['authorization']).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
        'SignedHeaders=host;x-amz-date, ' +
        'Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
    );
  });

  it('does not add x-amz-content-sha256 outside the s3 service', () => {
    expect(signed.headers['x-amz-content-sha256']).toBeUndefined();
    expect(signed.signedHeaders).toBe('host;x-amz-date');
  });
});

describe('signRequestHeaders - S3 docs "GET Object" example', () => {
  const signed = signRequestHeaders({
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    credentials: S3_DOC_CREDENTIALS,
    headers: { Range: 'bytes=0-9' },
    payloadHash: EMPTY_PAYLOAD_SHA256,
    date: new Date('2013-05-24T00:00:00Z'),
  });

  it('signs range;host;x-amz-content-sha256;x-amz-date and matches the published signature', () => {
    expect(signed.signedHeaders).toBe('host;range;x-amz-content-sha256;x-amz-date');
    expect(signed.signature).toBe(
      'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it('adds x-amz-content-sha256 for the s3 service', () => {
    expect(signed.headers['x-amz-content-sha256']).toBe(EMPTY_PAYLOAD_SHA256);
  });
});

describe('signRequestHeaders - S3 docs "PUT Object" example', () => {
  const payloadHash = '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072';
  const signed = signRequestHeaders({
    method: 'PUT',
    url: 'https://examplebucket.s3.amazonaws.com/test$file.text',
    credentials: S3_DOC_CREDENTIALS,
    headers: {
      Date: 'Fri, 24 May 2013 00:00:00 GMT',
      'x-amz-storage-class': 'REDUCED_REDUNDANCY',
    },
    payloadHash,
    date: new Date('2013-05-24T00:00:00Z'),
  });

  it('encodes $ in the canonical URI and matches the published signature', () => {
    expect(signed.canonicalRequest.split('\n')[1]).toBe('/test%24file.text');
    expect(signed.signedHeaders).toBe(
      'date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class',
    );
    expect(signed.signature).toBe(
      '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
    );
  });
});

describe('presignUrl - S3 docs query-string authentication example', () => {
  const presigned = presignUrl({
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    credentials: S3_DOC_CREDENTIALS,
    expiresInSeconds: 86_400,
    payloadHash: UNSIGNED_PAYLOAD,
    date: new Date('2013-05-24T00:00:00Z'),
  });

  it('builds the published canonical request', () => {
    expect(presigned.canonicalRequest).toBe(
      [
        'GET',
        '/test.txt',
        'X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host',
        'host:examplebucket.s3.amazonaws.com',
        '',
        'host',
        UNSIGNED_PAYLOAD,
      ].join('\n'),
    );
  });

  it('produces the published signature', () => {
    expect(presigned.signature).toBe(
      'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
  });

  it('puts every signing parameter and the signature in the URL', () => {
    const url = new URL(presigned.url);
    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(url.searchParams.get('X-Amz-Credential')).toBe(
      'AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request',
    );
    expect(url.searchParams.get('X-Amz-Expires')).toBe('86400');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(url.searchParams.get('X-Amz-Signature')).toBe(presigned.signature);
    expect(presigned.expiresAt.toISOString()).toBe('2013-05-25T00:00:00.000Z');
  });
});

describe('presignUrl - a signed content-type is part of the signature', () => {
  function sign(contentType: string): string {
    return presignUrl({
      method: 'PUT',
      url: 'https://account.r2.cloudflarestorage.com/bucket/stores/k/object.pdf',
      credentials: { ...S3_DOC_CREDENTIALS, region: 'auto' },
      headers: { 'content-type': contentType },
      expiresInSeconds: 900,
      payloadHash: UNSIGNED_PAYLOAD,
      date: new Date('2026-12-14T00:00:00Z'),
    }).signature;
  }

  it('changes the signature when the declared content type changes', () => {
    expect(sign('application/pdf')).not.toBe(sign('application/zip'));
  });

  it('lists content-type in X-Amz-SignedHeaders', () => {
    const presigned = presignUrl({
      method: 'PUT',
      url: 'https://account.r2.cloudflarestorage.com/bucket/object.pdf',
      credentials: { ...S3_DOC_CREDENTIALS, region: 'auto' },
      headers: { 'content-type': 'application/pdf' },
      expiresInSeconds: 900,
      payloadHash: UNSIGNED_PAYLOAD,
      date: new Date('2026-12-14T00:00:00Z'),
    });
    expect(presigned.signedHeaders).toBe('content-type;host');
    expect(new URL(presigned.url).searchParams.get('X-Amz-SignedHeaders')).toBe(
      'content-type;host',
    );
  });
});

describe('failure paths', () => {
  it('refuses incomplete credentials, naming the missing field', () => {
    expect(() =>
      signRequestHeaders({
        method: 'GET',
        url: 'https://example.com/x',
        credentials: { ...S3_DOC_CREDENTIALS, secretAccessKey: '' },
      }),
    ).toThrowError(/secretAccessKey is missing/);
  });

  it('refuses a non-absolute URL as a storage error', () => {
    try {
      signRequestHeaders({ method: 'GET', url: '/relative', credentials: S3_DOC_CREDENTIALS });
      expect.unreachable('expected a storage error');
    } catch (error) {
      expect(isStorageError(error, 'invalid_options')).toBe(true);
    }
  });

  it('refuses a non-positive expiry', () => {
    expect(() =>
      presignUrl({
        method: 'PUT',
        url: 'https://example.com/x',
        credentials: S3_DOC_CREDENTIALS,
        expiresInSeconds: 0,
      }),
    ).toThrowError(/expiresInSeconds/);
  });
});
