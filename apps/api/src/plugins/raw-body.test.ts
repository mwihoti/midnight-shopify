import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { useRawBody, WEBHOOK_BODY_LIMIT_BYTES } from './raw-body.js';

async function buildFixture() {
  const app = Fastify({ logger: false });
  // Default JSON parsing outside the scope...
  app.post('/plain', async (request) => ({
    parsed: request.body,
    hasRaw: request.rawBody !== undefined,
  }));
  // ...raw bytes inside the webhook-style scope.
  await app.register(async (scope) => {
    useRawBody(scope);
    scope.post('/hook', async (request) => ({
      raw: request.rawBody?.toString('utf8'),
      bodyIsBuffer: Buffer.isBuffer(request.body),
    }));
  });
  await app.ready();
  return app;
}

describe('useRawBody', () => {
  it('preserves the exact bytes (including whitespace) inside the scope only', async () => {
    const app = await buildFixture();
    try {
      const payload = '{ "id":  "evt_1" ,\n"amount": "5.00" }';
      const hook = await app.inject({
        method: 'POST',
        url: '/hook',
        headers: { 'content-type': 'application/json' },
        payload,
      });
      expect(hook.statusCode).toBe(200);
      expect(hook.json()).toEqual({ raw: payload, bodyIsBuffer: true });

      const plain = await app.inject({
        method: 'POST',
        url: '/plain',
        headers: { 'content-type': 'application/json' },
        payload,
      });
      expect(plain.json()).toEqual({ parsed: { id: 'evt_1', amount: '5.00' }, hasRaw: false });
    } finally {
      await app.close();
    }
  });

  it('accepts non-JSON content types without parsing them', async () => {
    const app = await buildFixture();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/hook',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'a=1&b=2',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().raw).toBe('a=1&b=2');
    } finally {
      await app.close();
    }
  });

  it('rejects oversized webhook bodies', async () => {
    const app = await buildFixture();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/hook',
        headers: { 'content-type': 'application/json' },
        payload: 'x'.repeat(WEBHOOK_BODY_LIMIT_BYTES + 1),
      });
      expect(response.statusCode).toBe(413);
    } finally {
      await app.close();
    }
  });
});
