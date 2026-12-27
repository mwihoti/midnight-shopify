import { formatMoney, money, type PublicProductDto } from '@veilcommerce/shared';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@veilcommerce/ui';
import Link from 'next/link';

import { AddToCart } from '@/components/add-to-cart';
import { cartPath } from '@/lib/cart/routes';
import { storePath } from '@/lib/site';

export interface StorefrontProductDetailProps {
  /** Store slug from the URL, already validated by `parsePublicSlugParam`. */
  storeSlug: string;
  /** `GET /v1/public/stores/:slug/products/:productSlug`: published products only. */
  product: PublicProductDto;
}

/**
 * The public product page body (M2 design §8.3): title, plain-text description, price, the asset
 * list as name / size / type text, and "Add to cart".
 *
 * Two rules here are the M2 acceptance gate itself and must not be relaxed:
 *
 * 1. **No download affordance of any kind.** No link, no button, no URL, no `data-` attribute and
 *    no `href` anywhere in this subtree resolves to an asset. The API cannot produce an object key
 *    or an address in M2 (`PublicProductAssetDto` carries `fileName`, `sizeBytes` and
 *    `contentType` only, read through a SECURITY DEFINER projection), and this component must not
 *    invent one: a buyer who has not purchased sees metadata and nothing else. Signed downloads
 *    arrive in M4 behind an entitlement check.
 * 2. **Merchant content is TEXT.** Title, description and file names are the first untrusted
 *    merchant-authored strings on a public page (THREAT_MODEL T14) and CSP is still report-only,
 *    so there is no backstop: they go through JSX text nodes, never
 *    `dangerouslySetInnerHTML` and never into an attribute that could be navigated. The
 *    description keeps its line breaks with `whitespace-pre-line`, which is CSS, not markup.
 */
export function StorefrontProductDetail({ storeSlug, product }: StorefrontProductDetailProps) {
  return (
    <div className="space-y-8" data-slot="storefront-product" data-product-slug={product.slug}>
      <div className="space-y-3">
        <nav aria-label="Breadcrumb" className="text-sm text-muted-foreground">
          <Link href={storePath(storeSlug)} className="underline-offset-4 hover:underline">
            &larr; Back to the catalogue
          </Link>
        </nav>
        <h1 className="text-3xl font-semibold tracking-tight" data-testid="product-title">
          {product.title}
        </h1>
        <p className="text-xl font-medium" data-testid="product-price">
          {formatMoney(money(product.priceMinor, product.currency))}
        </p>
      </div>

      {product.description === '' ? null : (
        <p
          className="max-w-prose whitespace-pre-line text-muted-foreground"
          data-testid="product-description"
        >
          {product.description}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr] lg:items-start">
        <Card data-slot="product-assets">
          <CardHeader>
            <CardTitle as="h2" className="text-lg">
              What you get
            </CardTitle>
            <CardDescription>
              {product.assets.length === 1 ? 'One file' : `${product.assets.length} files`},
              delivered after purchase.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {product.assets.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="product-assets-empty">
                The merchant has not listed the contents of this product.
              </p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {product.assets.map((asset, index) => (
                  <li
                    // File names are not unique per product (versions share a name), so the index
                    // is part of the key. It is never rendered and never addresses anything.
                    key={`${index}-${asset.fileName}`}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"
                    data-testid="product-asset"
                  >
                    <span className="font-medium break-all">{asset.fileName}</span>
                    <span className="text-muted-foreground">
                      {formatAssetSize(asset.sizeBytes)} &middot; {asset.contentType}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <Alert variant="info">
              <AlertTitle>Files are not downloadable from this page</AlertTitle>
              <AlertDescription>
                We keep the file private until you buy. Once payment clears, a download link shows
                up on your order page and lands in your inbox.
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>

        <Card data-slot="product-purchase" className="shadow-lift lg:sticky lg:top-24">
          <CardHeader>
            <CardTitle as="h2" className="text-lg">
              Add to your cart
            </CardTitle>
            <CardDescription>
              Prices are in {product.currency}. You&apos;ll see the final total in your cart.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <AddToCart storeSlug={storeSlug} productSlug={product.slug} />
            <p className="text-sm text-muted-foreground">
              <Link
                href={cartPath(storeSlug)}
                className="font-medium text-foreground underline-offset-4 hover:underline"
                data-testid="cart-link"
              >
                View cart
              </Link>
            </p>
            <div className="flex flex-wrap gap-2">
              <Badge variant="testnet">Testnet receipts</Badge>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/**
 * `sizeBytes` crosses the wire as a decimal string of bytes (the column is a `bigint`). Formatted
 * in binary units because that is how the 50 MiB / 1 MiB asset ceilings are expressed. A value that
 * is not a plain byte count is reported as unknown rather than rendered raw.
 */
function formatAssetSize(sizeBytes: string): string {
  if (!/^[0-9]+$/.test(sizeBytes)) return 'size unknown';
  const bytes = Number(sizeBytes);
  if (!Number.isSafeInteger(bytes)) return 'size unknown';
  if (bytes < 1024) return `${bytes} bytes`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KiB`;
  return `${(kib / 1024).toFixed(1)} MiB`;
}
