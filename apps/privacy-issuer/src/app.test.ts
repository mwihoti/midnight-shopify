import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildIssuerApp } from './app.js';
import { INTERNAL_TOKEN_HEADER } from './internal-auth.js';

const TOKEN = 'test-internal-token-0123456789abcdef0123456789'; // placeholder, tests only
const SECRET_REF = 'local-dev://issuer-key-placeholder';

let app: FastifyInstance;
let lockedApp: FastifyInstance;

beforeAll(async () => {
  app = await buildIssuerApp({
    logLevel: 'silent',
    networkId: 'undeployed',
    issuerSecretRef: SECRET_REF,
    internalToken: TOKEN,
  });
  lockedApp = await buildIssuerApp({
    logLevel: 'silent',
    networkId: 'undeployed',
    issuerSecretRef: SECRET_REF,
    internalToken: undefined,
  });
  await Promise.all([app.ready(), lockedApp.ready()]);
});

afterAll(async () => {
  await Promise.all([app.close(), lockedApp.close()]);
});

describe('privacy-issuer: health', () => {
  it('reports health without any token and without loaded key material', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      service: 'privacy-issuer',
      milestone: 'M0',
      networkId: 'undeployed',
      issuerKeyLoaded: false,
    });
  });
});

describe('privacy-issuer: internal auth', () => {
  it('rejects /v1 calls without the internal token', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/issuer/info' });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects a wrong token, including one of a different length', async () => {
    for (const bad of ['wrong', `${TOKEN}x`, TOKEN.slice(0, -1) + '0']) {
      const response = await app.inject({
        method: 'GET',
        url: '/v1/issuer/info',
        headers: { [INTERNAL_TOKEN_HEADER]: bad },
      });
      expect(response.statusCode).toBe(401);
    }
  });

  it('fails closed with 503 when no token is configured', async () => {
    const response = await lockedApp.inject({
      method: 'GET',
      url: '/v1/issuer/info',
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(response.json().error.message).toContain('ISSUER_INTERNAL_TOKEN');

    const health = await lockedApp.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
  });
});

describe('privacy-issuer: /v1/issuer/info', () => {
  it('describes a not_configured signer with a redacted key reference', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/issuer/info',
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      service: 'privacy-issuer',
      milestone: 'M0',
      networkId: 'undeployed',
      contractAddress: null,
      status: 'not_configured',
      capabilities: { issue: false, revoke: false, reconcile: false },
    });
    expect(body.keyRef).toBe('local-dev://***lder');
    expect(body.keyRef).not.toBe(SECRET_REF);
    expect(JSON.stringify(body)).not.toContain('issuer-key-placeholder');
    expect(body.implementation).toContain('NotConfiguredSigner');
  });

  it('returns the contract address when one is configured', async () => {
    const withContract = await buildIssuerApp({
      logLevel: 'silent',
      networkId: 'preprod',
      contractAddress: '0200abcdef',
      issuerSecretRef: 'vault://secret/veilcommerce/issuer/preprod',
      internalToken: TOKEN,
    });
    const response = await withContract.inject({
      method: 'GET',
      url: '/v1/issuer/info',
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
    });
    expect(response.json()).toMatchObject({
      networkId: 'preprod',
      contractAddress: '0200abcdef',
      keyRef: 'vault://***prod',
    });
    await withContract.close();
  });
});

describe('privacy-issuer: not implemented routes', () => {
  it('refuses issuance, revocation and lookup honestly until M5', async () => {
    for (const [method, url] of [
      ['POST', '/v1/issue'],
      ['POST', '/v1/revoke'],
      ['GET', '/v1/commitments/abc'],
    ] as const) {
      const response = await app.inject({
        method,
        url,
        headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
        ...(method === 'POST' ? { payload: {} } : {}),
      });
      expect(response.statusCode).toBe(501);
      expect(response.json().error.code).toBe('NOT_IMPLEMENTED');
      expect(response.json().error.message).toContain('M5');
    }
  });

  it('still requires the token for 501 routes', async () => {
    const response = await app.inject({ method: 'POST', url: '/v1/issue', payload: {} });
    expect(response.statusCode).toBe(401);
  });
});
