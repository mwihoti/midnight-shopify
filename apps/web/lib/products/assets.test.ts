import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  MAX_ASSETS_PER_PRODUCT,
  QUARANTINE_REASON_FALLBACK,
  assetCountLabel,
  canAddAsset,
  canPublish,
  canRemoveAsset,
  formatAssetSize,
  formatBytes,
  quarantineReasonMessage,
  summarizeAssets,
} from './assets';

/**
 * `@veilcommerce/storage` is not a dependency of `apps/web` (the web app never touches the port; it
 * only renders the reason codes the API hands back), so the reason list is read from the source
 * instead of imported — the same technique `packages/shared` uses to pin `MAX_CART_LINES` against
 * `@veilcommerce/commerce` without taking the dependency (M2 design §11, wave A deviation 20).
 */
function quarantineReasonsFromStorageSource(): string[] {
  const source = readFileSync(
    join(import.meta.dirname, '../../../../packages/storage/src/signatures.ts'),
    'utf8',
  );
  const block = /export const QUARANTINE_REASONS = \[([^\]]*)\] as const;/.exec(source);
  if (block === null) throw new Error('QUARANTINE_REASONS not found in packages/storage');
  return [...(block[1] ?? '').matchAll(/'([a-z0-9_]+)'/g)].map((match) => match[1] ?? '');
}

const QUARANTINE_REASONS = quarantineReasonsFromStorageSource();

describe('summarizeAssets', () => {
  it('counts each verification state', () => {
    expect(
      summarizeAssets([
        { state: 'verified' },
        { state: 'verified' },
        { state: 'pending' },
        { state: 'quarantined' },
      ]),
    ).toEqual({ total: 4, verified: 2, pending: 1, quarantined: 1 });
  });

  it('is all zeroes for no files', () => {
    expect(summarizeAssets([])).toEqual({ total: 0, verified: 0, pending: 0, quarantined: 0 });
  });

  it('counts an unknown state in the total only, never as verified', () => {
    const summary = summarizeAssets([{ state: 'scanned' } as unknown as { state: 'pending' }]);
    expect(summary).toEqual({ total: 1, verified: 0, pending: 0, quarantined: 0 });
    expect(canPublish(summary)).toBe(false);
  });
});

describe('canPublish', () => {
  it('needs at least one verified file, as the API does (422 otherwise)', () => {
    expect(canPublish(summarizeAssets([]))).toBe(false);
    expect(canPublish(summarizeAssets([{ state: 'pending' }]))).toBe(false);
    expect(canPublish(summarizeAssets([{ state: 'quarantined' }]))).toBe(false);
    expect(canPublish(summarizeAssets([{ state: 'verified' }]))).toBe(true);
  });
});

describe('canAddAsset', () => {
  it('stops at the per-product cap, not counting quarantined rows', () => {
    const verified = Array.from({ length: MAX_ASSETS_PER_PRODUCT }, () => ({
      state: 'verified' as const,
    }));
    expect(canAddAsset(summarizeAssets(verified.slice(0, -1)))).toBe(true);
    expect(canAddAsset(summarizeAssets(verified))).toBe(false);
    expect(canAddAsset(summarizeAssets([...verified, { state: 'quarantined' as const }]))).toBe(
      false,
    );
    expect(
      canAddAsset(summarizeAssets([...verified.slice(0, -1), { state: 'quarantined' as const }])),
    ).toBe(true);
  });
});

describe('assetCountLabel', () => {
  it('reads naturally for none, one and many', () => {
    expect(assetCountLabel(summarizeAssets([]))).toBe('No files');
    expect(assetCountLabel(summarizeAssets([{ state: 'verified' }]))).toBe('1 file · 1 verified');
    expect(assetCountLabel(summarizeAssets([{ state: 'verified' }, { state: 'pending' }]))).toBe(
      '2 files · 1 verified',
    );
  });
});

describe('canRemoveAsset', () => {
  it('allows pending and quarantined only; a verified version is frozen', () => {
    expect(canRemoveAsset({ state: 'pending' })).toBe(true);
    expect(canRemoveAsset({ state: 'quarantined' })).toBe(true);
    expect(canRemoveAsset({ state: 'verified' })).toBe(false);
  });
});

describe('formatBytes', () => {
  it('uses binary units, matching every M2 limit', () => {
    expect(formatBytes('0')).toBe('0 bytes');
    expect(formatBytes('1')).toBe('1 byte');
    expect(formatBytes('999')).toBe('999 bytes');
    expect(formatBytes('1024')).toBe('1 KiB');
    expect(formatBytes('1536')).toBe('1.5 KiB');
    expect(formatBytes(1_048_576)).toBe('1 MiB');
    expect(formatBytes(52_428_800)).toBe('50 MiB');
  });

  it('returns an unparseable value verbatim rather than throwing', () => {
    expect(formatBytes('not-a-number')).toBe('not-a-number');
    expect(formatBytes('-5')).toBe('-5');
  });

  it('handles a size beyond Number.MAX_SAFE_INTEGER without crashing', () => {
    expect(formatBytes('9007199254740993')).toContain('GiB');
  });
});

describe('formatAssetSize', () => {
  it('shows a dash while the size is unknown (pending)', () => {
    expect(formatAssetSize(null)).toBe('—');
    expect(formatAssetSize('2048')).toBe('2 KiB');
  });
});

describe('quarantineReasonMessage', () => {
  it('reads a non-empty reason list out of the storage package', () => {
    expect(QUARANTINE_REASONS.length).toBeGreaterThan(0);
    expect(QUARANTINE_REASONS).toContain('signature_mismatch');
  });

  it('has plain language for every reason the storage package can record', () => {
    for (const reason of QUARANTINE_REASONS) {
      const message = quarantineReasonMessage(reason);
      expect(message).not.toBe(QUARANTINE_REASON_FALLBACK);
      expect(message).not.toContain('_');
    }
  });

  it('falls back for an unknown or absent reason', () => {
    expect(quarantineReasonMessage(null)).toBe(QUARANTINE_REASON_FALLBACK);
    expect(quarantineReasonMessage('')).toBe(QUARANTINE_REASON_FALLBACK);
    expect(quarantineReasonMessage('from_the_future')).toBe(QUARANTINE_REASON_FALLBACK);
  });

  it('never claims the file was scanned for malware (ADR-0012 decision 7)', () => {
    for (const reason of [...QUARANTINE_REASONS, null]) {
      expect(quarantineReasonMessage(reason).toLowerCase()).not.toContain('malware');
      expect(quarantineReasonMessage(reason).toLowerCase()).not.toContain('virus');
    }
  });
});
