/**
 * Accepted content types and the magic-byte sniffer (M2 design §3.5, ADR-0012 decision 7).
 *
 * `complete` streams a stored object once, keeps the first {@link SIGNATURE_SAMPLE_BYTES} bytes and
 * requires the signature to match the content type the merchant declared. A mismatch is what stops a
 * `.exe` renamed to `.pdf`.
 *
 * **This is byte verification, not malware scanning.** A signature-correct PDF carrying a malicious
 * payload passes. A real scanner is an M6 item (ADR-0012, THREAT_MODEL).
 */
import { z } from 'zod';

/** The nine-entry allowlist. Mirrors the table in `docs/M2_DESIGN.md` §3.5; keep the two identical. */
export const ASSET_CONTENT_TYPES = [
  'application/pdf',
  'application/zip',
  'application/epub+zip',
  'image/png',
  'image/jpeg',
  'audio/mpeg',
  'video/mp4',
  'text/plain',
  'text/markdown',
] as const;

export type AssetContentType = (typeof ASSET_CONTENT_TYPES)[number];

export const assetContentTypeSchema = z.enum(ASSET_CONTENT_TYPES);

export function isAssetContentType(value: unknown): value is AssetContentType {
  return typeof value === 'string' && (ASSET_CONTENT_TYPES as readonly string[]).includes(value);
}

/** How many leading bytes `complete` captures while streaming (design §3.4 step 3). */
export const SIGNATURE_SAMPLE_BYTES = 64;

/**
 * Machine-readable quarantine reasons. Stored in `product_assets.quarantine_reason` and returned in
 * the `422` `details`; never a raw byte or a filename.
 */
export const QUARANTINE_REASONS = [
  'content_type_not_allowed',
  'object_missing',
  'size_mismatch',
  'too_large',
  'signature_mismatch',
  'not_utf8',
] as const;

export type QuarantineReason = (typeof QUARANTINE_REASONS)[number];

export type SignatureCheck =
  { readonly ok: true } | { readonly ok: false; readonly reason: QuarantineReason };

const OK: SignatureCheck = { ok: true };

function bytesOf(text: string): readonly number[] {
  return [...text].map((char) => char.charCodeAt(0));
}

/** One allowlist entry: either a set of accepted prefixes at an offset, or a UTF-8 requirement. */
interface SignatureRule {
  /** Accepted byte prefixes; the first that matches wins. Empty for the text types. */
  readonly prefixes: readonly (readonly number[])[];
  /** Offset the prefixes are compared at. `video/mp4` carries `ftyp` at offset 4. */
  readonly offset: number;
  /** `text/plain` and `text/markdown` have no signature and must decode as UTF-8 instead. */
  readonly utf8: boolean;
}

/** The §3.5 table as data, so a test can sweep every entry. */
export const SIGNATURE_RULES: Readonly<Record<AssetContentType, SignatureRule>> = {
  'application/pdf': { prefixes: [bytesOf('%PDF-')], offset: 0, utf8: false },
  'application/zip': {
    prefixes: [
      [0x50, 0x4b, 0x03, 0x04],
      [0x50, 0x4b, 0x05, 0x06],
      [0x50, 0x4b, 0x07, 0x08],
    ],
    offset: 0,
    utf8: false,
  },
  'application/epub+zip': { prefixes: [[0x50, 0x4b, 0x03, 0x04]], offset: 0, utf8: false },
  'image/png': {
    prefixes: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    offset: 0,
    utf8: false,
  },
  'image/jpeg': { prefixes: [[0xff, 0xd8, 0xff]], offset: 0, utf8: false },
  'audio/mpeg': {
    prefixes: [bytesOf('ID3'), [0xff, 0xfb], [0xff, 0xf3], [0xff, 0xf2]],
    offset: 0,
    utf8: false,
  },
  'video/mp4': { prefixes: [bytesOf('ftyp')], offset: 4, utf8: false },
  'text/plain': { prefixes: [], offset: 0, utf8: true },
  'text/markdown': { prefixes: [], offset: 0, utf8: true },
};

function startsWithAt(sample: Uint8Array, prefix: readonly number[], offset: number): boolean {
  if (sample.length < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (sample[offset + i] !== prefix[i]) return false;
  }
  return true;
}

/** True when the declared type is verified by decoding rather than by a magic prefix. */
export function requiresUtf8(contentType: string): boolean {
  return isAssetContentType(contentType) && SIGNATURE_RULES[contentType].utf8;
}

/**
 * Check the leading bytes of a stored object against its declared content type.
 *
 * For the two text types this validates the SAMPLE only, in streaming mode, so a multi-byte
 * character cut by the 64-byte boundary is not a failure. The whole body still has to decode: feed
 * every chunk to {@link createUtf8StreamValidator} while streaming and call `finish()` at the end.
 */
export function checkSignature(contentType: string, sample: Uint8Array): SignatureCheck {
  if (!isAssetContentType(contentType)) {
    return { ok: false, reason: 'content_type_not_allowed' };
  }
  const rule = SIGNATURE_RULES[contentType];
  if (rule.utf8) {
    return isUtf8Prefix(sample) ? OK : { ok: false, reason: 'not_utf8' };
  }
  for (const prefix of rule.prefixes) {
    if (startsWithAt(sample, prefix, rule.offset)) return OK;
  }
  return { ok: false, reason: 'signature_mismatch' };
}

/** True when `bytes` is valid UTF-8 apart from a possibly truncated trailing sequence. */
export function isUtf8Prefix(bytes: Uint8Array): boolean {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  try {
    decoder.decode(bytes, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/** True when the whole of `bytes` is valid UTF-8, including its last character. */
export function isUtf8(bytes: Uint8Array): boolean {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  try {
    decoder.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Incremental UTF-8 validator for the one-pass stream of design §3.4 step 3. `push` returns false as
 * soon as a chunk is invalid; `finish` returns false when the stream ended mid-character.
 */
export function createUtf8StreamValidator(): {
  push(chunk: Uint8Array): boolean;
  finish(): boolean;
} {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  let failed = false;
  return {
    push(chunk: Uint8Array): boolean {
      if (failed) return false;
      try {
        decoder.decode(chunk, { stream: true });
      } catch {
        failed = true;
      }
      return !failed;
    },
    finish(): boolean {
      if (failed) return false;
      try {
        decoder.decode(new Uint8Array(0));
      } catch {
        failed = true;
      }
      return !failed;
    },
  };
}
