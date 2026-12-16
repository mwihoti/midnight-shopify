import { describe, expect, it, vi } from 'vitest';

import { createHttpEmailAdapter } from './http.js';

describe('createHttpEmailAdapter', () => {
  it('requires an api key and a from address', () => {
    expect(() => createHttpEmailAdapter({ apiKey: '', from: 'a@example.com' })).toThrow(
      /apiKey is required/,
    );
    expect(() => createHttpEmailAdapter({ apiKey: 'key', from: '' })).toThrow(/from is required/);
  });

  it('posts the message to the configured endpoint with a bearer token', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 }),
    );
    const adapter = createHttpEmailAdapter({
      apiKey: 'secret-key',
      from: 'no-reply@example.com',
      apiBaseUrl: 'https://api.example.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const result = await adapter.send({ to: 'buyer@example.com', subject: 'hi', text: 'body' });

    expect(result).toEqual({ provider: 'http', providerMessageId: 'msg_1' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.example.test/emails');
    expect(init.headers).toMatchObject({ authorization: 'Bearer secret-key' });
    expect(JSON.parse(init.body as string)).toMatchObject({
      from: 'no-reply@example.com',
      to: ['buyer@example.com'],
      subject: 'hi',
      text: 'body',
    });
  });

  it('raises UPSTREAM_UNAVAILABLE on a non-2xx response, without leaking the key', async () => {
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 500 }));
    const adapter = createHttpEmailAdapter({
      apiKey: 'secret-key',
      from: 'no-reply@example.com',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(
      adapter.send({ to: 'buyer@example.com', subject: 'hi', text: 'body' }),
    ).rejects.toMatchObject({ name: 'AppError', code: 'UPSTREAM_UNAVAILABLE' });
  });

  it('raises UPSTREAM_UNAVAILABLE when the request itself throws', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down');
    });
    const adapter = createHttpEmailAdapter({
      apiKey: 'secret-key',
      from: 'no-reply@example.com',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(
      adapter.send({ to: 'buyer@example.com', subject: 'hi', text: 'body' }),
    ).rejects.toMatchObject({ name: 'AppError', code: 'UPSTREAM_UNAVAILABLE' });
  });
});
