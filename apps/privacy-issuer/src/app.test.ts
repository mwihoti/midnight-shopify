import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildIssuerApp } from './app.js';
import { INTERNAL_TOKEN_HEADER } from './internal-auth.js';

const TOKEN = 'test-internal-token-0123456789abcdef0123456789'; // placeholder, tests only
/** A real, supported scheme (M5): resolves to `MidnightSimulationSigner`. */
const LOCAL_DEV_SECRET_REF = 'local-dev://issuer-key-placeholder';
/** A real reference SHAPE, but a scheme this build does not integrate with yet. */
const UNSUPPORTED_SECRET_REF = 'vault://secret/veilcommerce/issuer/preprod';
const COMMITMENT_A = 'aa'.repeat(32);

let app: FastifyInstance;
let lockedApp: FastifyInstance;
let unsupportedApp: FastifyInstance;

beforeAll(async () => {
  app = await buildIssuerApp({
    logLevel: 'silent',
    networkId: 'undeployed',
    issuerSecretRef: LOCAL_DEV_SECRET_REF,
    internalToken: TOKEN,
  });
  lockedApp = await buildIssuerApp({
    logLevel: 'silent',
    networkId: 'undeployed',
    issuerSecretRef: LOCAL_DEV_SECRET_REF,
    internalToken: undefined,
  });
  unsupportedApp = await buildIssuerApp({
    logLevel: 'silent',
    networkId: 'preprod',
    contractAddress: '0200abcdef',
    issuerSecretRef: UNSUPPORTED_SECRET_REF,
    internalToken: TOKEN,
  });
  await Promise.all([app.ready(), lockedApp.ready(), unsupportedApp.ready()]);
});

afterAll(async () => {
  await Promise.all([app.close(), lockedApp.close(), unsupportedApp.close()]);
});

describe('privacy-issuer: health', () => {
  it('reports a loaded key for a resolvable (local-dev://) reference', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      service: 'privacy-issuer',
      milestone: 'M5',
      networkId: 'undeployed',
      issuerKeyLoaded: true,
    });
  });

  it('reports no loaded key for an unsupported secret-backend scheme', async () => {
    const response = await unsupportedApp.inject({ method: 'GET', url: '/health' });
    expect(response.json().issuerKeyLoaded).toBe(false);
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
  it('describes a ready simulation signer for a local-dev:// reference, with a redacted key', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/issuer/info',
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      service: 'privacy-issuer',
      milestone: 'M5',
      networkId: 'undeployed',
      status: 'ready',
      capabilities: { issue: true, revoke: true, reconcile: true },
    });
    expect(body.keyRef).toBe('local-dev://***lder');
    expect(body.keyRef).not.toBe(LOCAL_DEV_SECRET_REF);
    expect(JSON.stringify(body)).not.toContain('issuer-key-placeholder');
    expect(body.implementation).toContain('MidnightSimulationSigner');
    // A real (sampled) simulated contract address, not the configured `contractAddress` option -
    // the simulation signer always deploys its own (see midnight-simulation-signer.ts).
    expect(typeof body.contractAddress).toBe('string');
  });

  it('describes a not_configured signer for an unsupported secret-backend scheme', async () => {
    const response = await unsupportedApp.inject({
      method: 'GET',
      url: '/v1/issuer/info',
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
    });
    const body = response.json();
    expect(body).toMatchObject({
      networkId: 'preprod',
      contractAddress: '0200abcdef',
      status: 'not_configured',
      capabilities: { issue: false, revoke: false, reconcile: false },
    });
    expect(body.keyRef).toBe('vault://***prod');
    expect(body.implementation).toContain('NotConfiguredSigner');
    expect(body.implementation).toContain('no secret-backend integration');
  });
});

describe('privacy-issuer: /v1/issue, /v1/revoke, /v1/commitments (local-dev:// simulation signer)', () => {
  it('issues a commitment, finds it as issued, then revokes it', async () => {
    const issueResponse = await app.inject({
      method: 'POST',
      url: '/v1/issue',
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
      payload: { storeId: 's1', credentialId: 'c1', commitment: COMMITMENT_A, issuanceId: 'i1' },
    });
    expect(issueResponse.statusCode).toBe(200);
    const receipt = issueResponse.json();
    expect(receipt).toMatchObject({ networkId: 'undeployed' });
    expect(typeof receipt.txId).toBe('string');
    expect(typeof receipt.submittedAt).toBe('string');

    const lookup = await app.inject({
      method: 'GET',
      url: `/v1/commitments/${COMMITMENT_A}`,
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
    });
    expect(lookup.json()).toEqual({ state: 'issued' });

    const revokeResponse = await app.inject({
      method: 'POST',
      url: '/v1/revoke',
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
      payload: {
        storeId: 's1',
        credentialId: 'c1',
        commitment: COMMITMENT_A,
        reason: 'refund_confirmed',
      },
    });
    expect(revokeResponse.statusCode).toBe(200);

    const revokedLookup = await app.inject({
      method: 'GET',
      url: `/v1/commitments/${COMMITMENT_A}`,
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
    });
    expect(revokedLookup.json()).toEqual({ state: 'revoked' });
  });

  it('reports absent for a commitment that was never issued', async () => {
    const lookup = await app.inject({
      method: 'GET',
      url: `/v1/commitments/${'cc'.repeat(32)}`,
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
    });
    expect(lookup.json()).toEqual({ state: 'absent' });
  });

  it('rejects a malformed commitment with 400, not 500', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/issue',
      headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
      payload: { storeId: 's1', credentialId: 'c1', commitment: 'not-hex', issuanceId: 'i1' },
    });
    expect(response.statusCode).toBe(400);
  });
});

describe('privacy-issuer: issue/revoke/lookup answer 503 for an unsupported secret-backend scheme', () => {
  it('still fails closed, honestly, rather than succeeding against nothing', async () => {
    for (const [method, url] of [
      ['POST', '/v1/issue'],
      ['POST', '/v1/revoke'],
      ['GET', `/v1/commitments/${COMMITMENT_A}`],
    ] as const) {
      const response = await unsupportedApp.inject({
        method,
        url,
        headers: { [INTERNAL_TOKEN_HEADER]: TOKEN },
        ...(method === 'POST'
          ? {
              payload: {
                storeId: 's1',
                credentialId: 'c1',
                commitment: COMMITMENT_A,
                issuanceId: 'i1',
                reason: 'refund_confirmed',
              },
            }
          : {}),
      });
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe('UPSTREAM_UNAVAILABLE');
      expect(response.json().error.message).toContain('no secret-backend integration');
    }
  });

  it('still requires the token for these routes', async () => {
    const response = await unsupportedApp.inject({ method: 'POST', url: '/v1/issue', payload: {} });
    expect(response.statusCode).toBe(401);
  });
});
