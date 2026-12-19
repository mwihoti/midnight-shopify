import { describe, expect, it } from 'vitest';

import {
  createCredentialApi,
  messageForStatus,
  parseChallenge,
  parseDescriptor,
} from '../src/island/api.js';
import { CREDENTIAL_TEXT } from '../src/island/text.js';

const ENTITLEMENT = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';
const ORDER = '6a1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';

function stubFetch(responses: Array<{ status: number; body?: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('unexpected extra request');
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), {
      status: next.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const api = (fetchImpl: typeof fetch) =>
  createCredentialApi({
    apiBaseUrl: 'https://shop.example/',
    storeSlug: 'demo',
    orderId: ORDER,
    entitlementId: ENTITLEMENT,
    fetchImpl,
  });

const descriptor = {
  entitlementId: ENTITLEMENT,
  scopeHex: 'aa'.repeat(32),
  networkId: 'undeployed',
  contractAddress: '02'.repeat(32),
  claimed: false,
  credentialStatus: null,
};

describe('credential API client', () => {
  it('builds the entitlement-scoped path and never sends credentials', async () => {
    const { calls, fetchImpl } = stubFetch([{ status: 200, body: descriptor }]);
    const outcome = await api(fetchImpl).getDescriptor();
    expect(outcome.ok).toBe(true);
    expect(calls[0]?.url).toBe(
      `https://shop.example/v1/public/stores/demo/orders/${ORDER}/entitlements/${ENTITLEMENT}/credential`,
    );
    expect(calls[0]?.init.credentials).toBe('omit');
  });

  it('rejects a descriptor missing required fields', () => {
    expect(parseDescriptor({ ...descriptor, scopeHex: 'nothex' })).toBeUndefined();
    expect(parseDescriptor({ ...descriptor, credentialStatus: 'bogus' })).toBeUndefined();
    expect(parseDescriptor(descriptor)).toBeDefined();
  });

  it('posts the claim body and maps each answer to a clear outcome', async () => {
    const body = {
      commitment: 'c'.repeat(64),
      holderPublicKey: 'd'.repeat(64),
      signature: 'e'.repeat(128),
    };
    const { calls, fetchImpl } = stubFetch([
      { status: 200, body: { id: 'x' } },
      { status: 409, body: { error: { code: 'CONFLICT' } } },
      { status: 404, body: { error: { code: 'NOT_FOUND' } } },
      { status: 400, body: { error: { code: 'BAD_REQUEST' } } },
    ]);
    const client = api(fetchImpl);
    expect(await client.claim(body)).toEqual({ ok: true, value: true });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(body);
    expect(await client.claim(body)).toEqual({
      ok: false,
      status: 409,
      message: CREDENTIAL_TEXT.claimConflict,
    });
    expect(await client.claim(body)).toEqual({
      ok: false,
      status: 404,
      message: CREDENTIAL_TEXT.notFound,
    });
    expect(await client.claim(body)).toEqual({
      ok: false,
      status: 400,
      message: CREDENTIAL_TEXT.badRequest,
    });
  });

  it('parses a challenge and polls its status', async () => {
    const challenge = {
      challengeId: '11111111-2222-4333-8444-555555555555',
      challenge: '01'.repeat(32),
      epoch: '1',
      deadline: 1_900_000_000,
      scopeHex: 'aa'.repeat(32),
      entitlementIdHex: 'bb'.repeat(32),
      proofRecordHex: 'cc'.repeat(32),
      contractAddress: '02'.repeat(32),
      networkId: 'undeployed',
    };
    expect(parseChallenge({ ...challenge, deadline: 'soon' })).toBeUndefined();
    const { fetchImpl } = stubFetch([
      { status: 201, body: challenge },
      {
        status: 200,
        body: {
          challengeId: challenge.challengeId,
          status: 'verified',
          deadline: challenge.deadline,
        },
      },
    ]);
    const client = api(fetchImpl);
    const created = await client.createChallenge();
    expect(created.ok && created.value.challengeId).toBe(challenge.challengeId);
    const status = await client.getChallenge(challenge.challengeId);
    expect(status.ok && status.value.status).toBe('verified');
  });

  it('answers unknown messages with the generic unavailable text', () => {
    expect(messageForStatus(500)).toBe(CREDENTIAL_TEXT.unavailable);
    expect(messageForStatus(503)).toBe(CREDENTIAL_TEXT.unavailable);
  });
});
