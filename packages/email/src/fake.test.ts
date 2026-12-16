import { describe, expect, it } from 'vitest';

import { createFakeEmailAdapter } from './fake.js';

describe('createFakeEmailAdapter', () => {
  it('refuses to construct outside local/test', () => {
    expect(() => createFakeEmailAdapter({ appEnv: 'production', nodeEnv: 'production' })).toThrow(
      /APP_ENV=local or NODE_ENV=test/,
    );
  });

  it('records every send instead of delivering anything', async () => {
    const adapter = createFakeEmailAdapter({ appEnv: 'local' });
    const result = await adapter.send({
      to: 'buyer@example.com',
      subject: 'hello',
      text: 'world',
    });
    expect(result.provider).toBe('fake');
    expect(adapter.sent).toHaveLength(1);
    expect(adapter.sent[0]).toEqual({ to: 'buyer@example.com', subject: 'hello', text: 'world' });
  });

  it('accumulates sends across calls, oldest first', async () => {
    const adapter = createFakeEmailAdapter({ appEnv: 'local' });
    await adapter.send({ to: 'a@example.com', subject: 'first', text: '1' });
    await adapter.send({ to: 'b@example.com', subject: 'second', text: '2' });
    expect(adapter.sent.map((m) => m.subject)).toEqual(['first', 'second']);
  });
});
