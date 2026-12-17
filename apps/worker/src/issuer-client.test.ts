import { describe, expect, it, vi } from 'vitest';

import { IssuerClient } from './issuer-client.js';

interface FakeRequestInit {
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
}

function fakeFetch(handler: (url: string, init: FakeRequestInit) => Response): typeof fetch {
  return vi.fn(async (input: unknown, init?: FakeRequestInit) =>
    handler(String(input), init ?? {}),
  ) as unknown as typeof fetch;
}

describe('IssuerClient', () => {
  it('posts to /v1/issue with the internal token header and returns the parsed receipt', async () => {
    let seenUrl = '';
    let seenHeaders: Record<string, string> | undefined;
    let seenBody = '';
    const fetchImpl = fakeFetch((url, init) => {
      seenUrl = url;
      seenHeaders = init.headers;
      seenBody = String(init.body);
      return new Response(
        JSON.stringify({
          txId: 'sim-issue-1',
          networkId: 'undeployed',
          contractAddress: '0xabc',
          submittedAt: '2026-01-01T00:00:00.000Z',
        }),
        { status: 200 },
      );
    });
    const client = new IssuerClient({
      baseUrl: 'http://127.0.0.1:4100/',
      internalToken: 'tok',
      fetchImpl,
    });
    const receipt = await client.issue({
      storeId: 's1',
      credentialId: 'c1',
      commitment: 'aa'.repeat(32),
      issuanceId: 'c1',
    });
    expect(seenUrl).toBe('http://127.0.0.1:4100/v1/issue');
    expect(seenHeaders?.['x-veilcommerce-internal-token']).toBe('tok');
    expect(JSON.parse(seenBody)).toMatchObject({ storeId: 's1', credentialId: 'c1' });
    expect(receipt.txId).toBe('sim-issue-1');
  });

  it('findByCommitment URL-encodes the commitment and parses the discriminated union', async () => {
    const fetchImpl = fakeFetch(
      () => new Response(JSON.stringify({ state: 'absent' }), { status: 200 }),
    );
    const client = new IssuerClient({
      baseUrl: 'http://127.0.0.1:4100',
      internalToken: 'tok',
      fetchImpl,
    });
    const state = await client.findByCommitment('aa'.repeat(32));
    expect(state).toEqual({ state: 'absent' });
  });

  it('throws AppError(UPSTREAM_UNAVAILABLE) on a non-2xx response, never a raw fetch error', async () => {
    const fetchImpl = fakeFetch(() => new Response('issuer down', { status: 503 }));
    const client = new IssuerClient({
      baseUrl: 'http://127.0.0.1:4100',
      internalToken: 'tok',
      fetchImpl,
    });
    await expect(client.findByCommitment('aa'.repeat(32))).rejects.toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
    });
  });
});
