/**
 * Presentation of the files attached to a product (M2 design §3, §8.1). Pure; unit tested in
 * `assets.test.ts`.
 *
 * Nothing here produces or consumes an address for an object: `ProductAssetDto` carries no
 * `objectKey` by construction (M2 design §7.6) and M2 ships no code path that returns asset bytes
 * to anyone. A file name is merchant-authored plain text and is rendered as text only.
 */
import type { ProductAssetDto } from '@veilcommerce/shared';

/** Per-product cap enforced by `productAssetsRepository.createPending` (M2 design §3.5). */
export const MAX_ASSETS_PER_PRODUCT = 10;

/** How many files of each verification state a product has. */
export interface AssetSummary {
  total: number;
  pending: number;
  verified: number;
  quarantined: number;
}

export const EMPTY_ASSET_SUMMARY: AssetSummary = {
  total: 0,
  pending: 0,
  verified: 0,
  quarantined: 0,
};

/**
 * Count the files by state. An unknown state (a value this build does not know) is counted in
 * `total` only, so a future state never silently reads as "verified".
 */
export function summarizeAssets(assets: readonly Pick<ProductAssetDto, 'state'>[]): AssetSummary {
  const summary: AssetSummary = { total: 0, pending: 0, verified: 0, quarantined: 0 };
  for (const asset of assets) {
    summary.total += 1;
    const state: string = asset.state;
    if (state === 'pending' || state === 'verified' || state === 'quarantined') {
      summary[state] += 1;
    }
  }
  return summary;
}

/** The publish precondition of M2 design §5.3, asked of a list the page already has. */
export function canPublish(summary: AssetSummary): boolean {
  return summary.verified > 0;
}

/** `true` while the product may take another upload (`MAX_ASSETS_PER_PRODUCT` counts non-quarantined rows). */
export function canAddAsset(summary: AssetSummary): boolean {
  return summary.total - summary.quarantined < MAX_ASSETS_PER_PRODUCT;
}

/**
 * Short count for the list column: "2 files · 1 verified". Deliberately mentions the verified count
 * because that is the one that decides whether the product can be published.
 */
export function assetCountLabel(summary: AssetSummary): string {
  if (summary.total === 0) return 'No files';
  const files = summary.total === 1 ? '1 file' : `${summary.total} files`;
  return `${files} · ${summary.verified} verified`;
}

/**
 * Only `pending` and `quarantined` rows may be removed: a `verified` version is frozen, because
 * `order_items.asset_version` points at it and the API answers 409 for a delete (M2 design §5.3).
 */
export function canRemoveAsset(asset: Pick<ProductAssetDto, 'state'>): boolean {
  return asset.state === 'pending' || asset.state === 'quarantined';
}

/**
 * Byte count for display. `sizeBytes` crosses the wire as a decimal string (the column is a
 * `bigint`) and is `null` while `pending`, because the server has not read the bytes yet.
 */
export function formatAssetSize(sizeBytes: string | null): string {
  if (sizeBytes === null) return '—';
  return formatBytes(sizeBytes);
}

const BYTE_UNITS = ['bytes', 'KiB', 'MiB', 'GiB'] as const;

/**
 * `1536` -> `1.5 KiB`. Binary units, because every limit in M2 (`MAX_ASSET_BYTES` 50 MiB,
 * `MAX_SINK_UPLOAD_BYTES` 1 MiB) is binary. Parsed as a `BigInt` so a value beyond `Number.MAX_SAFE_INTEGER`
 * cannot be silently rounded; anything unparseable is returned verbatim.
 */
export function formatBytes(value: string | number): string {
  let bytes: number;
  try {
    bytes = Number(BigInt(typeof value === 'number' ? Math.trunc(value) : value.trim()));
  } catch {
    return String(value);
  }
  if (!Number.isFinite(bytes) || bytes < 0) return String(value);
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  let scaled = bytes;
  let unit = 0;
  while (scaled >= 1024 && unit < BYTE_UNITS.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  const rounded = scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1);
  return `${rounded.replace(/\.0$/, '')} ${BYTE_UNITS[unit] ?? 'bytes'}`;
}

/**
 * Plain language for `product_assets.quarantine_reason` (`QUARANTINE_REASONS` in
 * `@veilcommerce/storage`). The stored value is a machine-readable code and never raw bytes; this
 * is the only place that turns one into a sentence a merchant can act on.
 *
 * M2 verifies BYTES, it does not scan for malware (ADR-0012 decision 7), so no message here may
 * suggest that a file was checked for malicious content.
 */
export const QUARANTINE_REASON_MESSAGES: Readonly<Record<string, string>> = {
  content_type_not_allowed:
    'That file type is not accepted. Allowed types are PDF, ZIP, EPUB, PNG, JPEG, MP3, MP4, plain text and Markdown.',
  object_missing:
    'The file never arrived in storage, so there was nothing to check. Upload it again.',
  size_mismatch:
    'The file that arrived was not the size the browser declared. Upload it again; if it keeps happening the file may be changing while it is read.',
  too_large: 'The file is larger than this deployment allows.',
  signature_mismatch:
    'The contents do not match the chosen file type — for example a file named “.pdf” that is not a PDF. The file was rejected and deleted; check the file and upload it again.',
  not_utf8:
    'A text file has to be valid UTF-8. Re-save it with UTF-8 encoding and upload it again.',
};

export const QUARANTINE_REASON_FALLBACK =
  'The file failed verification and was deleted. Upload it again.';

/** Message for a reason code; an unknown code falls back without ever showing raw bytes. */
export function quarantineReasonMessage(reason: string | null): string {
  if (reason === null || reason === '') return QUARANTINE_REASON_FALLBACK;
  return QUARANTINE_REASON_MESSAGES[reason] ?? QUARANTINE_REASON_FALLBACK;
}
