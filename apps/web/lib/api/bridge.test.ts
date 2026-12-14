import { describe, expect, it } from 'vitest';

import {
  MAX_BODY_BYTES,
  declaredContentLength,
  exceedsBodyLimit,
  forwardableHeaders,
  isStaticHealthRequest,
  payloadTooLargeBody,
  redactErrorMessage,
  requestIdFor,
  staticHealthBody,
  staticHealthResponse,
  toFastifyUrl,
  toInjectOptions,
  toResponse,
  trustedClientIp,
  trustsForwardedFor,
  upstreamUnavailableBody,
} from './bridge';

describe('toFastifyUrl', () => {
  it('strips the /api prefix and keeps the query string', () => {
    expect(toFastifyUrl('http://localhost:3000/api/v1/meta?x=1&y=2')).toBe('/v1/meta?x=1&y=2');
    expect(toFastifyUrl('http://localhost:3000/api/health')).toBe('/health');
  });

  it('maps the bare prefix to the root path', () => {
    expect(toFastifyUrl('http://localhost:3000/api')).toBe('/');
    expect(toFastifyUrl('http://localhost:3000/api/')).toBe('/');
    expect(toFastifyUrl('http://localhost:3000/api?x=1')).toBe('/?x=1');
  });

  it('does not touch paths that merely start with "api"', () => {
    expect(toFastifyUrl('http://localhost:3000/apiary')).toBe('/apiary');
  });
});

describe('toInjectOptions', () => {
  const body = Buffer.from('{"a":1}');

  it('forwards method, path, query and ordinary headers', () => {
    const request = new Request('http://localhost:3000/api/v1/auth/login?debug=1', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'vc_session=abc',
        origin: 'http://localhost:3000',
        'X-Request-Id': 'req-1',
      },
    });
    const options = toInjectOptions(request, { bodyBuffer: body, trustedIp: undefined });
    expect(options.method).toBe('POST');
    expect(options.url).toBe('/v1/auth/login?debug=1');
    expect(options.headers['content-type']).toBe('application/json');
    expect(options.headers['cookie']).toBe('vc_session=abc');
    expect(options.headers['origin']).toBe('http://localhost:3000');
    expect(options.headers['x-request-id']).toBe('req-1');
    expect(options.payload).toBe(body);
    expect(options).not.toHaveProperty('remoteAddress');
  });

  it('drops hop-by-hop headers and every x-veil-* header', () => {
    const headers = new Headers({
      'content-length': '7',
      'transfer-encoding': 'chunked',
      connection: 'keep-alive',
      'keep-alive': 'timeout=5',
      upgrade: 'h2c',
      te: 'trailers',
      'x-veil-user-id': 'spoofed',
      'X-Veil-Anything': 'spoofed',
      accept: 'application/json',
    });
    expect(forwardableHeaders(headers)).toEqual({ accept: 'application/json' });
  });

  it('passes a payload only for methods with bodies', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const request = new Request('http://localhost:3000/api/health', { method });
      const options = toInjectOptions(request, { bodyBuffer: body, trustedIp: undefined });
      expect(options).not.toHaveProperty('payload');
    }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const request = new Request('http://localhost:3000/api/v1/stores', { method });
      const options = toInjectOptions(request, { bodyBuffer: body, trustedIp: undefined });
      expect(options.payload).toBe(body);
    }
  });

  it('sets remoteAddress only when a trusted ip is given', () => {
    const request = new Request('http://localhost:3000/api/health');
    expect(toInjectOptions(request, { bodyBuffer: undefined, trustedIp: '203.0.113.9' })).toEqual(
      expect.objectContaining({ remoteAddress: '203.0.113.9' }),
    );
    expect(
      toInjectOptions(request, { bodyBuffer: undefined, trustedIp: undefined }),
    ).not.toHaveProperty('remoteAddress');
  });
});

describe('trustedClientIp', () => {
  const headers = new Headers({
    'x-forwarded-for': '203.0.113.9, 10.0.0.1',
    'x-real-ip': '198.51.100.7',
  });

  it('ignores the forwarding headers outside Vercel when TRUST_PROXY is off (the default)', () => {
    expect(trustedClientIp(headers, { onVercel: false })).toBeUndefined();
    expect(trustedClientIp(headers, { onVercel: false, trustProxy: false })).toBeUndefined();
    expect(trustedClientIp(headers, { onVercel: false, trustProxy: [] })).toBeUndefined();
  });

  it('takes the first x-forwarded-for entry on Vercel', () => {
    expect(trustedClientIp(headers, { onVercel: true })).toBe('203.0.113.9');
    expect(trustedClientIp(headers, { onVercel: true, trustProxy: false })).toBe('203.0.113.9');
  });

  it('takes the first x-forwarded-for entry outside Vercel when TRUST_PROXY names a proxy', () => {
    expect(trustedClientIp(headers, { onVercel: false, trustProxy: true })).toBe('203.0.113.9');
    expect(trustedClientIp(headers, { onVercel: false, trustProxy: ['10.0.0.0/8'] })).toBe(
      '203.0.113.9',
    );
    // x-real-ip is a Vercel header; a self-hosted proxy is only trusted for x-forwarded-for.
    expect(
      trustedClientIp(new Headers({ 'x-real-ip': '198.51.100.7' }), {
        onVercel: false,
        trustProxy: true,
      }),
    ).toBeUndefined();
  });

  it('reads TRUST_PROXY as "true or a non-empty list"', () => {
    expect(trustsForwardedFor(true)).toBe(true);
    expect(trustsForwardedFor(['loopback'])).toBe(true);
    expect(trustsForwardedFor(false)).toBe(false);
    expect(trustsForwardedFor([])).toBe(false);
    expect(trustsForwardedFor(undefined)).toBe(false);
  });

  it('falls back to x-real-ip, then to undefined', () => {
    expect(
      trustedClientIp(new Headers({ 'x-real-ip': ' 198.51.100.7 ' }), { onVercel: true }),
    ).toBe('198.51.100.7');
    expect(
      trustedClientIp(new Headers({ 'x-forwarded-for': ' , ' }), { onVercel: true }),
    ).toBeUndefined();
    expect(trustedClientIp(new Headers(), { onVercel: true })).toBeUndefined();
  });
});

describe('toResponse', () => {
  it('copies status, headers and the raw body', async () => {
    const response = toResponse({
      statusCode: 201,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'x-request-id': 'abc',
        'content-length': 11,
        connection: 'keep-alive',
        'transfer-encoding': 'chunked',
      },
      rawPayload: Buffer.from('{"ok":true}'),
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('x-request-id')).toBe('abc');
    expect(response.headers.get('content-length')).toBe('11');
    expect(response.headers.has('connection')).toBe(false);
    expect(response.headers.has('transfer-encoding')).toBe(false);
    expect(await response.text()).toBe('{"ok":true}');
  });

  it('appends every set-cookie value separately', () => {
    const response = toResponse({
      statusCode: 200,
      headers: {
        'set-cookie': [
          'vc_session=abc; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax',
          'other=1; Path=/',
        ],
      },
      rawPayload: Buffer.alloc(0),
    });
    expect(response.headers.getSetCookie()).toEqual([
      'vc_session=abc; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax',
      'other=1; Path=/',
    ]);
  });

  it('keeps a single set-cookie string as one cookie', () => {
    const response = toResponse({
      statusCode: 204,
      headers: { 'set-cookie': 'vc_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax' },
      rawPayload: Buffer.alloc(0),
    });
    expect(response.headers.getSetCookie()).toEqual([
      'vc_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax',
    ]);
    expect(response.body).toBeNull();
  });

  it('sends no body for HEAD and for null-body statuses', () => {
    const payload = Buffer.from('{"ok":true}');
    expect(
      toResponse({ statusCode: 200, headers: {}, rawPayload: payload }, { method: 'HEAD' }).body,
    ).toBeNull();
    expect(toResponse({ statusCode: 304, headers: {}, rawPayload: payload }).body).toBeNull();
    expect(
      toResponse({ statusCode: 200, headers: {}, rawPayload: payload }, { method: 'GET' }).body,
    ).not.toBeNull();
  });
});

describe('static health answer', () => {
  it('matches GET and HEAD on /api/health only', () => {
    expect(isStaticHealthRequest('GET', 'http://localhost:3000/api/health')).toBe(true);
    expect(isStaticHealthRequest('HEAD', 'http://localhost:3000/api/health?x=1')).toBe(true);
    expect(isStaticHealthRequest('get', 'http://localhost:3000/api/health')).toBe(true);
    expect(isStaticHealthRequest('POST', 'http://localhost:3000/api/health')).toBe(false);
    expect(isStaticHealthRequest('GET', 'http://localhost:3000/api/ready')).toBe(false);
    expect(isStaticHealthRequest('GET', 'http://localhost:3000/api/health/x')).toBe(false);
    expect(isStaticHealthRequest('GET', 'http://localhost:3000/api/v1/health')).toBe(false);
  });

  it('answers 200 with the liveness body, no-store and the request id', async () => {
    const response = staticHealthResponse('GET', 'r1');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-request-id')).toBe('r1');
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual(staticHealthBody());
    expect(staticHealthBody()).toEqual({ status: 'ok', service: 'api', hosted: 'vercel-function' });
  });

  it('sends headers only for HEAD', () => {
    const response = staticHealthResponse('HEAD', 'r2');
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(response.headers.get('x-request-id')).toBe('r2');
  });
});

describe('body limit', () => {
  it('mirrors the API bodyLimit (1 MiB)', () => {
    expect(MAX_BODY_BYTES).toBe(1024 * 1024);
  });

  it('reads a well-formed content-length and ignores a missing or malformed one', () => {
    expect(declaredContentLength(new Headers({ 'content-length': '2097152' }))).toBe(2097152);
    expect(declaredContentLength(new Headers({ 'content-length': ' 12 ' }))).toBe(12);
    expect(declaredContentLength(new Headers())).toBeUndefined();
    expect(declaredContentLength(new Headers({ 'content-length': 'abc' }))).toBeUndefined();
    expect(declaredContentLength(new Headers({ 'content-length': '-1' }))).toBeUndefined();
  });

  it('refuses only a declared size above the limit', () => {
    expect(exceedsBodyLimit(new Headers({ 'content-length': String(MAX_BODY_BYTES) }))).toBe(false);
    expect(exceedsBodyLimit(new Headers({ 'content-length': String(MAX_BODY_BYTES + 1) }))).toBe(
      true,
    );
    expect(exceedsBodyLimit(new Headers({ 'content-length': String(2 * MAX_BODY_BYTES) }))).toBe(
      true,
    );
    expect(exceedsBodyLimit(new Headers())).toBe(false);
  });

  it('shapes the 413 like the API error envelope', () => {
    expect(payloadTooLargeBody('r3')).toEqual({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: `Request body exceeds the ${MAX_BODY_BYTES} byte limit`,
        requestId: 'r3',
      },
    });
  });
});

describe('bridge-emitted envelopes', () => {
  it('reuses a well-formed upstream request id and mints one otherwise', () => {
    expect(requestIdFor(new Headers({ 'x-request-id': 'req_1.a-b' }))).toBe('req_1.a-b');
    expect(requestIdFor(new Headers({ 'x-request-id': 'bad id!' }))).toMatch(/^[0-9a-f-]{36}$/);
    expect(requestIdFor(new Headers())).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('shapes the 503 like the API error envelope', () => {
    expect(upstreamUnavailableBody('r1')).toEqual({
      error: { code: 'UPSTREAM_UNAVAILABLE', message: 'API unavailable', requestId: 'r1' },
    });
  });

  it('redacts credentials embedded in URLs before logging', () => {
    const error = new Error('connect failed for postgres://veil:s3cret@db.example:5432/veil');
    expect(redactErrorMessage(error)).toBe(
      'Error: connect failed for postgres://***@db.example:5432/veil',
    );
    expect(redactErrorMessage('oops')).toBe('non-Error value was thrown');
  });
});
