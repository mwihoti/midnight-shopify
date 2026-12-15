import { describe, expect, it } from 'vitest';

import {
  ASSET_CONTENT_TYPES,
  QUARANTINE_REASONS,
  SIGNATURE_RULES,
  SIGNATURE_SAMPLE_BYTES,
  assetContentTypeSchema,
  checkSignature,
  createUtf8StreamValidator,
  isAssetContentType,
  isUtf8,
  requiresUtf8,
} from './signatures.js';
import type { AssetContentType } from './signatures.js';

/** One byte sequence per allowlist entry that MUST pass, and the type it belongs to. */
const VALID_SAMPLES: Readonly<Record<AssetContentType, Uint8Array>> = {
  'application/pdf': new Uint8Array([...Buffer.from('%PDF-1.7\n%âãÏÓ')]),
  'application/zip': new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]),
  'application/epub+zip': new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x0a, 0x00]),
  'image/png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
  'image/jpeg': new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  'audio/mpeg': new Uint8Array([...Buffer.from('ID3'), 0x03, 0x00]),
  'video/mp4': new Uint8Array([0x00, 0x00, 0x00, 0x18, ...Buffer.from('ftypmp42')]),
  'text/plain': new Uint8Array([...Buffer.from('hello, world\n')]),
  'text/markdown': new Uint8Array([...Buffer.from('# heading\n')]),
};

describe('ASSET_CONTENT_TYPES', () => {
  it('is exactly the nine-entry allowlist of design §3.5, in table order', () => {
    expect([...ASSET_CONTENT_TYPES]).toEqual([
      'application/pdf',
      'application/zip',
      'application/epub+zip',
      'image/png',
      'image/jpeg',
      'audio/mpeg',
      'video/mp4',
      'text/plain',
      'text/markdown',
    ]);
  });

  it('has a rule for every entry and no rule for anything else', () => {
    expect(Object.keys(SIGNATURE_RULES).sort()).toEqual([...ASSET_CONTENT_TYPES].sort());
  });

  it('accepts only allowlisted types', () => {
    expect(assetContentTypeSchema.safeParse('application/pdf').success).toBe(true);
    for (const bad of [
      'application/octet-stream',
      'application/x-msdownload',
      'text/html',
      'image/svg+xml',
      'application/pdf; charset=utf-8',
      'APPLICATION/PDF',
      '',
    ]) {
      expect(assetContentTypeSchema.safeParse(bad).success, bad).toBe(false);
      expect(isAssetContentType(bad), bad).toBe(false);
    }
  });
});

describe('checkSignature - every allowlist entry accepts its own signature', () => {
  for (const contentType of ASSET_CONTENT_TYPES) {
    it(`accepts ${contentType}`, () => {
      expect(checkSignature(contentType, VALID_SAMPLES[contentType])).toEqual({ ok: true });
    });
  }

  it('accepts every documented zip variant', () => {
    for (const third of [0x03, 0x05, 0x07]) {
      const fourth = third === 0x03 ? 0x04 : third === 0x05 ? 0x06 : 0x08;
      expect(
        checkSignature('application/zip', new Uint8Array([0x50, 0x4b, third, fourth])),
        `PK ${third}`,
      ).toEqual({ ok: true });
    }
  });

  it('accepts every documented mp3 frame sync as well as ID3', () => {
    for (const second of [0xfb, 0xf3, 0xf2]) {
      expect(
        checkSignature('audio/mpeg', new Uint8Array([0xff, second, 0x90, 0x00])),
        String(second),
      ).toEqual({ ok: true });
    }
  });
});

describe('checkSignature - a mismatch per allowlist entry', () => {
  // The renamed .exe of design §3.4 step 4: a DOS/PE header declared as each accepted type.
  const mzExe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0xff, 0xfe]);

  for (const contentType of ASSET_CONTENT_TYPES) {
    it(`quarantines an .exe declared as ${contentType}`, () => {
      const result = checkSignature(contentType, mzExe);
      expect(result.ok).toBe(false);
      expect(result).toEqual({
        ok: false,
        reason: requiresUtf8(contentType) ? 'not_utf8' : 'signature_mismatch',
      });
    });
  }

  it('quarantines each binary type when handed another type’s signature', () => {
    const wrong: ReadonlyArray<readonly [AssetContentType, AssetContentType]> = [
      ['application/pdf', 'image/png'],
      ['application/zip', 'application/pdf'],
      ['application/epub+zip', 'image/jpeg'],
      ['image/png', 'application/pdf'],
      ['image/jpeg', 'image/png'],
      ['audio/mpeg', 'application/pdf'],
      ['video/mp4', 'application/zip'],
    ];
    for (const [declared, actual] of wrong) {
      expect(checkSignature(declared, VALID_SAMPLES[actual]), `${declared} vs ${actual}`).toEqual({
        ok: false,
        reason: 'signature_mismatch',
      });
    }
  });

  it('rejects a zip64 end-of-central-directory for epub, which requires PK\\x03\\x04', () => {
    expect(
      checkSignature('application/epub+zip', new Uint8Array([0x50, 0x4b, 0x05, 0x06])),
    ).toEqual({ ok: false, reason: 'signature_mismatch' });
  });

  it('requires ftyp at offset 4, not at offset 0', () => {
    expect(
      checkSignature('video/mp4', new Uint8Array([...Buffer.from('ftyp'), 0, 0, 0, 0])),
    ).toEqual({ ok: false, reason: 'signature_mismatch' });
  });

  it('rejects a truncated signature rather than reading past the sample', () => {
    expect(checkSignature('image/png', new Uint8Array([0x89, 0x50]))).toEqual({
      ok: false,
      reason: 'signature_mismatch',
    });
    expect(checkSignature('application/pdf', new Uint8Array(0))).toEqual({
      ok: false,
      reason: 'signature_mismatch',
    });
  });

  it('rejects a content type that is not on the allowlist at all', () => {
    expect(checkSignature('application/x-msdownload', VALID_SAMPLES['application/pdf'])).toEqual({
      ok: false,
      reason: 'content_type_not_allowed',
    });
  });

  it('only ever reports a reason from QUARANTINE_REASONS', () => {
    const result = checkSignature('image/png', new Uint8Array([0x00]));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(QUARANTINE_REASONS).toContain(result.reason);
  });
});

describe('the two text types are checked by decoding, not by a prefix', () => {
  it('accepts valid UTF-8 including multi-byte characters', () => {
    for (const contentType of ['text/plain', 'text/markdown'] as const) {
      expect(requiresUtf8(contentType)).toBe(true);
      expect(
        checkSignature(contentType, new Uint8Array([...Buffer.from('héllo — naïve 🌍')])),
        contentType,
      ).toEqual({ ok: true });
    }
  });

  it('rejects bytes that are not UTF-8', () => {
    for (const bad of [
      new Uint8Array([0xff, 0xfe, 0x41, 0x00]), // UTF-16LE BOM
      new Uint8Array([0x80, 0x81]), // lone continuation bytes
      new Uint8Array([0xc3, 0x28]), // bad two-byte sequence
      new Uint8Array([0xed, 0xa0, 0x80]), // surrogate half
    ]) {
      expect(checkSignature('text/plain', bad), String([...bad])).toEqual({
        ok: false,
        reason: 'not_utf8',
      });
    }
  });

  it('tolerates a multi-byte character cut by the 64-byte sample boundary', () => {
    const text = Buffer.from(`${'a'.repeat(SIGNATURE_SAMPLE_BYTES - 1)}é`);
    const sample = new Uint8Array(text.subarray(0, SIGNATURE_SAMPLE_BYTES));
    // The sample ends on the first byte of a two-byte character.
    expect(sample[SIGNATURE_SAMPLE_BYTES - 1]).toBe(0xc3);
    expect(checkSignature('text/plain', sample)).toEqual({ ok: true });
    // The whole body still has to decode, which is what the stream validator is for.
    expect(isUtf8(sample)).toBe(false);
    expect(isUtf8(new Uint8Array(text))).toBe(true);
  });
});

describe('createUtf8StreamValidator', () => {
  it('accepts a character split across two chunks', () => {
    const validator = createUtf8StreamValidator();
    expect(validator.push(new Uint8Array([0xc3]))).toBe(true);
    expect(validator.push(new Uint8Array([0xa9]))).toBe(true);
    expect(validator.finish()).toBe(true);
  });

  it('fails a stream that ends mid-character', () => {
    const validator = createUtf8StreamValidator();
    expect(validator.push(new Uint8Array([0x61, 0xc3]))).toBe(true);
    expect(validator.finish()).toBe(false);
  });

  it('fails on the offending chunk and stays failed', () => {
    const validator = createUtf8StreamValidator();
    expect(validator.push(new Uint8Array([0x80]))).toBe(false);
    expect(validator.push(new Uint8Array([0x61]))).toBe(false);
    expect(validator.finish()).toBe(false);
  });
});
