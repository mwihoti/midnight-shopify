import type { ProductDto } from '@veilcommerce/shared';
import {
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
import Link from 'next/link';

import { ProductStatusPill } from '@/components/product-status-pill';
import { type AssetSummary, assetCountLabel } from '@/lib/products/assets';
import { formatProductPrice } from '@/lib/products/price';
import { newProductPath, productEditPath } from '@/lib/products/routes';

export interface ProductListProps {
  storeId: string;
  /** `GET /v1/stores/:id/products` items; the API already scoped them to the caller's store. */
  products: readonly ProductDto[];
  /**
   * File counts per product id. `ProductDto` carries no asset count, so the page reads them with
   * one `GET …/assets` per row; a row whose request failed is `null` and renders as "—" rather
   * than failing the whole page.
   */
  assetSummaries: ReadonlyMap<string, AssetSummary | null>;
  /** Owners and admins only; a `member` sees the table without the create action (API: 403). */
  canManage: boolean;
}

/**
 * Merchant product table (M2 design §8.1): title, slug, status pill, price through
 * `lib/products/price.ts`, the file count that decides whether the product can be published, and a
 * link to the edit page. Server component; the empty state is its own exported component, as
 * `StoreListEmpty` is.
 */
export function ProductList({ storeId, products, assetSummaries, canManage }: ProductListProps) {
  if (products.length === 0) return <ProductListEmpty storeId={storeId} canManage={canManage} />;

  return (
    <Table data-slot="product-list" containerClassName="rounded-lg border border-border">
      <TableHeader>
        <TableRow>
          <TableHead>Product</TableHead>
          <TableHead>Slug</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Price</TableHead>
          <TableHead>Files</TableHead>
          <TableHead className="text-right">Links</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {products.map((product) => {
          const summary = assetSummaries.get(product.id);
          return (
            <TableRow key={product.id} data-testid="product-row" data-product-id={product.id}>
              <TableCell className="font-medium">
                <Link
                  href={productEditPath(storeId, product.id)}
                  className="underline-offset-4 hover:underline"
                >
                  {product.title}
                </Link>
              </TableCell>
              <TableCell>
                <code className="font-mono text-xs">{product.slug}</code>
              </TableCell>
              <TableCell>
                <ProductStatusPill status={product.status} />
              </TableCell>
              <TableCell data-testid="product-price">
                {formatProductPrice(product.priceMinor, product.currency)}
              </TableCell>
              <TableCell data-testid="product-assets">
                {summary === undefined || summary === null ? '—' : assetCountLabel(summary)}
              </TableCell>
              <TableCell className="text-right">
                <Button asChild variant="outline" size="sm">
                  <Link href={productEditPath(storeId, product.id)}>Edit</Link>
                </Button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

export interface ProductListEmptyProps {
  storeId: string;
  canManage: boolean;
}

export function ProductListEmpty({ storeId, canManage }: ProductListEmptyProps) {
  return (
    <Card data-slot="product-list-empty" data-testid="product-list-empty" className="max-w-xl">
      <CardHeader>
        <CardTitle as="h2">No products yet</CardTitle>
        <CardDescription>
          A product is one digital file (or a few versions of one) with a title and a price. It
          starts as a draft that only your organisation can see; upload a file, wait for it to be
          verified, then publish it. Buyers never see a download link until they have purchased.
        </CardDescription>
      </CardHeader>
      {canManage ? (
        <CardContent>
          <Button asChild>
            <Link href={newProductPath(storeId)}>Create your first product</Link>
          </Button>
        </CardContent>
      ) : null}
    </Card>
  );
}
