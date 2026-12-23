import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CREDENTIAL_WRITE_RATE_LIMIT } from './routes/v1/credentials.js';
import { DOWNLOAD_RATE_LIMIT } from './routes/v1/downloads.js';
import { type ApiServer, buildServer } from './server.js';
import { okProbes, stubDb, testEnv } from './test-env.js';

/**
 * Per-route rate limits on the anonymous M4/M5 routes (THREAT_MODEL T12/T19, closed in M6): the
 * download stream, credential-claim and challenge creation each get their own bucket below the
 * global ceiling. The ceilings are functions gated on `NODE_ENV === 'test'` (the
 * `CHECKOUT_RATE_LIMIT` pattern), so these tests build one server as `development` to see the real
 * numbers and one as `test` to prove the suites' relaxation still applies. The handlers themselves
 * are irrelevant here (the stub DbHandle would refuse them); `@fastify/rate-limit` runs in
 * `onRequest`, before validation and the handler, so the `x-ratelimit-*` headers and the 429 flip
 * prove the bucket is attached regardless of what the route then returns.
 */

const ORIGIN = 'http://localhost:3000';
const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const CLAIM_URL = `/v1/public/stores/some-store/orders/${UUID_A}/entitlements/${UUID_B}/credential-claim`;
const CHALLENGES_URL = `/v1/public/stores/some-store/orders/${UUID_A}/entitlements/${UUID_B}/credential-challenges`;
const CLAIM_CHALLENGES_URL = `/v1/public/stores/some-store/orders/${UUID_A}/entitlements/${UUID_B}/credential-claim-challenges`;

function unitServer(nodeEnv: 'development' | 'test'): Promise<ApiServer> {
  return buildServer({
    env: testEnv({ APP_BASE_URL: ORIGIN, NODE_ENV: nodeEnv }),
    db: stubDb(),
    skipLoginCheck: true,
    probes: okProbes,
  });
}

describe('per-route rate limits (download, credential claim/challenges)', () => {
  let dev: ApiServer;
  let test: ApiServer;

  beforeAll(async () => {
    dev = await unitServer('development');
    test = await unitServer('test');
    await Promise.all([dev.ready(), test.ready()]);
  });

  afterAll(async () => {
    await Promise.all([dev.close(), test.close()]);
  });

  it('the download route carries its own 30/min bucket', async () => {
    const response = await dev.inject({ method: 'GET', url: '/v1/public/downloads/some-token' });
    expect(response.headers['x-ratelimit-limit']).toBe('30');
  });

  it('credential-claim carries its own 10/min bucket', async () => {
    const response = await dev.inject({
      method: 'POST',
      url: CLAIM_URL,
      headers: { origin: ORIGIN },
      payload: {},
    });
    expect(response.headers['x-ratelimit-limit']).toBe('10');
  });

  it('challenge creation carries its own 10/min bucket', async () => {
    const response = await dev.inject({
      method: 'POST',
      url: CHALLENGES_URL,
      headers: { origin: ORIGIN },
      payload: {},
    });
    expect(response.headers['x-ratelimit-limit']).toBe('10');
  });

  it('claim-challenge minting (the T11 nonce route, a signature-free DB write) carries the same 10/min bucket', async () => {
    const response = await dev.inject({
      method: 'POST',
      url: CLAIM_CHALLENGES_URL,
      headers: { origin: ORIGIN },
      payload: {},
    });
    expect(response.headers['x-ratelimit-limit']).toBe('10');
  });

  it('the 11th claim attempt from one IP is 429 RATE_LIMITED; another IP is unaffected', async () => {
    // Malformed bodies on purpose: schema validation rejects them (400) after the limiter has
    // counted the request, so the flip to 429 is observable without a database.
    const hammer = '198.51.100.7';
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const response = await dev.inject({
        method: 'POST',
        url: CLAIM_URL,
        headers: { origin: ORIGIN },
        payload: {},
        remoteAddress: hammer,
      });
      expect(response.statusCode, `attempt ${String(attempt)}`).toBe(400);
    }
    const limited = await dev.inject({
      method: 'POST',
      url: CLAIM_URL,
      headers: { origin: ORIGIN },
      payload: {},
      remoteAddress: hammer,
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('RATE_LIMITED');
    expect(limited.headers['retry-after']).toBeDefined();

    const other = await dev.inject({
      method: 'POST',
      url: CLAIM_URL,
      headers: { origin: ORIGIN },
      payload: {},
      remoteAddress: '203.0.113.9',
    });
    expect(other.statusCode).toBe(400);
  });

  it('NODE_ENV=test relaxes every per-route bucket so integration suites cannot trip them', async () => {
    const download = await test.inject({ method: 'GET', url: '/v1/public/downloads/some-token' });
    expect(download.headers['x-ratelimit-limit']).toBe('10000');
    const claim = await test.inject({
      method: 'POST',
      url: CLAIM_URL,
      headers: { origin: ORIGIN },
      payload: {},
    });
    expect(claim.headers['x-ratelimit-limit']).toBe('10000');
  });

  it('the exported ceilings are what the docs say', () => {
    const asRequest = (nodeEnv: string) =>
      ({ server: { env: { NODE_ENV: nodeEnv } } }) as Parameters<typeof DOWNLOAD_RATE_LIMIT.max>[0];
    expect(DOWNLOAD_RATE_LIMIT.max(asRequest('production'))).toBe(30);
    expect(CREDENTIAL_WRITE_RATE_LIMIT.max(asRequest('production'))).toBe(10);
    expect(DOWNLOAD_RATE_LIMIT.timeWindow).toBe('1 minute');
    expect(CREDENTIAL_WRITE_RATE_LIMIT.timeWindow).toBe('1 minute');
  });
});
