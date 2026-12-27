import type { ProductDto } from '@veilcommerce/shared';
import {
  Button,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@veilcommerce/ui';
import { Package } from 'lucide-react';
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
          <TableHead>Status</TableHead>
          <TableHead>Price</TableHead>
          <TableHead>Files</TableHead>
          <TableHead className="text-right">Edit</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {products.map((product) => {
          const summary = assetSummaries.get(product.id);
          return (
            <TableRow key={product.id} data-testid="product-row" data-product-id={product.id}>
              <TableCell>
                <div className="flex flex-col gap-0.5">
                  <Link
                    href={productEditPath(storeId, product.id)}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {product.title}
                  </Link>
                  <code className="font-mono text-xs text-muted-foreground">
                    /products/{product.slug}
                  </code>
                </div>
              </TableCell>
              <TableCell>
                <ProductStatusPill status={product.status} />
              </TableCell>
              <TableCell data-testid="product-price">
                {formatProductPrice(product.priceMinor, product.currency)}
              </TableCell>
              <TableCell data-testid="product-assets" className="text-muted-foreground">
                {summary === undefined || summary === null ? 'Unknown' : assetCountLabel(summary)}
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
    <EmptyState
      data-slot="product-list-empty"
      data-testid="product-list-empty"
      className="max-w-xl"
      icon={<Package />}
      title="No products yet"
      description="A product is a file (or a few versions of it) with a title and a price. Add one, upload the file, check it looks right, then publish."
      action={
        canManage ? (
          <Button asChild>
            <Link href={newProductPath(storeId)}>Create your first product</Link>
          </Button>
        ) : undefined
      }
    />
  );
}
