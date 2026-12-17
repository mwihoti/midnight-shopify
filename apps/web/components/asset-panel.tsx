import type { ProductAssetDto } from '@veilcommerce/shared';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@veilcommerce/ui';

import { removeAssetAction } from '@/app/dashboard/[storeId]/products/[productId]/actions';
import { AssetUpload } from '@/components/asset-upload';
import { AssetStatePill } from '@/components/product-status-pill';
import {
  MAX_ASSETS_PER_PRODUCT,
  canAddAsset,
  canPublish,
  canRemoveAsset,
  formatAssetSize,
  quarantineReasonMessage,
  summarizeAssets,
} from '@/lib/products/assets';

export interface AssetPanelProps {
  storeId: string;
  productId: string;
  /** `GET /v1/stores/:id/products/:productId/assets` items. Carries no object key, by construction. */
  assets: readonly ProductAssetDto[];
  /** Owners and admins only; a `member` sees the list without the upload or remove actions. */
  canManage: boolean;
}

/**
 * The files attached to one product (M2 design §3, §8.1).
 *
 * Every row is metadata only: the merchant's own file name, the declared type, the size the SERVER
 * measured and the verification state. There is deliberately **no download affordance here** — M2
 * shipped no code path that returns asset bytes or an address for them, for a merchant or for a
 * buyer, and this merchant-facing file panel still doesn't add one. Downloads are gated behind a
 * paid entitlement and a single-use token instead (M4, `/downloads/[token]`, ADR-0012 decision 6).
 *
 * A new upload always creates a new version: a `verified` version is immutable and can only be
 * superseded, never replaced, because a sold file must keep resolving.
 */
export function AssetPanel({ storeId, productId, assets, canManage }: AssetPanelProps) {
  const summary = summarizeAssets(assets);
  const publishable = canPublish(summary);
  const accepting = canAddAsset(summary);

  return (
    <Card data-slot="asset-panel" data-testid="asset-panel">
      <CardHeader>
        <CardTitle as="h2">Files</CardTitle>
        <CardDescription>
          Each upload is verified on the server — the size, the SHA-256 and the file signature are
          checked against the type you chose — and only a <strong>verified</strong> file lets the
          product be published. This checks the bytes; it is not a malware scan. Up to{' '}
          {MAX_ASSETS_PER_PRODUCT} files per product.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {!publishable ? (
          <Alert variant="info" data-testid="asset-publish-hint">
            <AlertTitle>No verified file yet</AlertTitle>
            <AlertDescription>
              This product cannot be published until at least one file has been uploaded and
              verified. Buyers only ever see the file name, size and type.
            </AlertDescription>
          </Alert>
        ) : null}

        {assets.length === 0 ? (
          <AssetPanelEmpty />
        ) : (
          <Table data-slot="asset-list" containerClassName="rounded-lg border border-border">
            <TableHeader>
              <TableRow>
                <TableHead>Version</TableHead>
                <TableHead>File</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Size</TableHead>
                <TableHead>State</TableHead>
                {canManage ? <TableHead className="text-right">Actions</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {assets.map((asset) => (
                <TableRow key={asset.id} data-testid="asset-row" data-asset-id={asset.id}>
                  <TableCell className="font-mono text-xs">v{asset.version}</TableCell>
                  <TableCell className="font-medium whitespace-normal">
                    {/* Merchant-authored plain text: rendered as text, never as markup (T14). */}
                    {asset.fileName}
                    {asset.state === 'quarantined' ? (
                      <p
                        className="mt-1 text-xs font-normal text-muted-foreground"
                        data-testid="asset-quarantine-reason"
                      >
                        {quarantineReasonMessage(asset.quarantineReason)}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{asset.contentType}</TableCell>
                  <TableCell>{formatAssetSize(asset.sizeBytes)}</TableCell>
                  <TableCell>
                    <AssetStatePill state={asset.state} />
                  </TableCell>
                  {canManage ? (
                    <TableCell className="text-right">
                      {canRemoveAsset(asset) ? (
                        <form
                          action={removeAssetAction}
                          data-slot="asset-remove-form"
                          className="inline"
                        >
                          <input type="hidden" name="storeId" value={storeId} />
                          <input type="hidden" name="productId" value={productId} />
                          <input type="hidden" name="assetId" value={asset.id} />
                          <Button type="submit" variant="outline" size="sm">
                            Remove file
                          </Button>
                        </form>
                      ) : (
                        <span className="text-xs text-muted-foreground">Kept</span>
                      )}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {canManage ? (
          accepting ? (
            <AssetUpload storeId={storeId} productId={productId} />
          ) : (
            <Alert variant="warning" data-testid="asset-limit-reached">
              <AlertTitle>File limit reached</AlertTitle>
              <AlertDescription>
                This product already has {MAX_ASSETS_PER_PRODUCT} files. Remove one that is awaiting
                bytes, or create a new product.
              </AlertDescription>
            </Alert>
          )
        ) : (
          <p className="text-sm text-muted-foreground">
            Uploading and removing files is reserved for owners and admins.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export function AssetPanelEmpty() {
  return (
    <div
      className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground"
      data-slot="asset-list-empty"
      data-testid="asset-list-empty"
    >
      No files yet. Upload the file buyers will receive — a PDF, ZIP, EPUB, PNG, JPEG, MP3, MP4,
      plain text or Markdown file. Nothing is public until the product is published, and the bytes
      are never served to anyone in this milestone.
    </div>
  );
}
