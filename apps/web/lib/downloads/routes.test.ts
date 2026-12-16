import { describe, expect, it } from 'vitest';

import { parseDownloadTokenParam } from './routes';

const VALID_TOKEN = 'a'.repeat(64);

describe('parseDownloadTokenParam', () => {
  it('accepts a 64-character lowercase hex token', () => {
    expect(parseDownloadTokenParam(VALID_TOKEN)).toBe(VALID_TOKEN);
  });

  it('rejects anything that is not that exact shape', () => {
    for (const value of [
      undefined,
      '',
      'A'.repeat(64), // uppercase
      'a'.repeat(63),
      'a'.repeat(65),
      `${'a'.repeat(63)}z`, // not hex
      '../../etc/passwd',
      'a'.repeat(64) + ' ',
    ]) {
      expect(parseDownloadTokenParam(value)).toBeUndefined();
    }
  });
});
