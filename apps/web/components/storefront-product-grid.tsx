import { formatMoney, money, type PublicProductSummaryDto } from '@veilcommerce/shared';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
} from '@veilcommerce/ui';
import { ArrowRight, PackageOpen } from 'lucide-react';
import Link from 'next/link';

import { productPath } from '@/lib/site';

export interface StorefrontProductGridProps {
  /** Store slug from the URL, already validated by `parsePublicSlugParam`. */
  storeSlug: string;
  /** `GET /v1/public/stores/:slug/products` items: published products only, no ids. */
  products: readonly PublicProductSummaryDto[];
}

/**
 * The published catalogue on `/s/[slug]` (M2 design §8.3): one card per product, each linking to
 * its product page. Responsive with the breakpoints the dashboard already uses — a single column
 * under `sm`, two from `sm`, three from `lg`.
 *
 * Titles are merchant-authored plain text and are rendered as **text**: never
 * `dangerouslySetInnerHTML`, never an `href` built from one (THREAT_MODEL T14; CSP is still
 * report-only, so there is no backstop). The only interpolation is `productPath`, which encodes the
 * slug, and the slug has already passed the shared slug pattern on the way in.
 *
 * `priceMinor` arrives as a decimal string of integer minor units because it is a `bigint` in the
 * database; `money()` + `formatMoney()` keep the arithmetic exact and never see a float.
 */
export function StorefrontProductGrid({ storeSlug, products }: StorefrontProductGridProps) {
  if (products.length === 0) return <StorefrontProductGridEmpty />;

  return (
    <ul
      className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3"
      data-slot="storefront-product-grid"
    >
      {products.map((product) => (
        <li key={product.slug}>
          <Card
            interactive
            className="group h-full"
            data-testid="product-card"
            data-product-slug={product.slug}
          >
            <CardHeader>
              <CardTitle as="h3" className="text-lg leading-snug">
                <Link
                  href={productPath(storeSlug, product.slug)}
                  className="underline-offset-4 group-hover:underline"
                >
                  {product.title}
                </Link>
              </CardTitle>
              <CardDescription
                className="text-base font-semibold text-foreground"
                data-testid="product-price"
              >
                {formatMoney(money(product.priceMinor, product.currency))}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button asChild variant="outline" size="sm" className="group-hover:border-primary/50">
                <Link href={productPath(storeSlug, product.slug)}>
                  View product
                  <ArrowRight aria-hidden="true" />
                </Link>
              </Button>
            </CardContent>
          </Card>
        </li>
      ))}
    </ul>
  );
}

/**
 * A published store with nothing published in it. An exported component, not inline JSX, following
 * `StoreListEmpty` (M2 design §8.1).
 */
export function StorefrontProductGridEmpty() {
  return (
    <EmptyState
      data-slot="storefront-product-grid-empty"
      data-testid="product-grid-empty"
      titleAs="h3"
      icon={<PackageOpen />}
      title="Nothing published yet"
      description="This shop is live but the first product isn't up yet. Check back soon."
    />
  );
}
