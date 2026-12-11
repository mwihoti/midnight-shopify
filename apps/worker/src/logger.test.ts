import { Writable } from 'node:stream';

import { pino } from 'pino';
import { describe, expect, it } from 'vitest';

import { REDACT_PATHS } from './logger.js';

describe('worker logger redaction', () => {
  it('redacts connection strings, secrets and buyer PII', () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(String(chunk));
        callback();
      },
    });
    const logger = pino({ level: 'info', redact: { paths: [...REDACT_PATHS] } }, sink);
    logger.info(
      {
        REDIS_URL: 'redis://user:pw@host:6379',
        job: { email: 'buyer@example.com', token: 'abc', orderId: 'o1' },
        ISSUER_SECRET_REF: 'vault://x',
      },
      'hello',
    );
    const line = lines.join('');
    expect(line).not.toContain('redis://user:pw');
    expect(line).not.toContain('buyer@example.com');
    expect(line).not.toContain('vault://x');
    expect(line).not.toContain('"token":"abc"');
    expect(line).toContain('"orderId":"o1"');
  });
});
