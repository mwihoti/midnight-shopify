import type { PublicProductDto } from '@veilcommerce/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';

import { StorefrontProductDetail } from '@/components/storefront-product-detail';
import { apiCall } from '@/lib/api/server';
import { getPublicEnv } from '@/lib/public-env';
import { productPath } from '@/lib/site';
import { parsePublicSlugParam } from '@/lib/stores/routes';

/** A product's price, description and asset list change without a deploy; nothing is cached. */
export const dynamic = 'force-dynamic';

interface ProductPageProps {
  params: Promise<{ slug: string; productSlug: string }>;
}

/**
 * `GET /v1/public/stores/:slug/products/:productSlug` (M2 design §7.2), shared between
 * `generateMetadata` and the page through React `cache`, so one request makes one API call.
 *
 * `null` covers every reason a buyer may not see this product and they are deliberately
 * indistinguishable: unknown store, draft or archived store, unknown product, draft or archived
 * product. The API answers one 404 body for all of them and this page renders one 404 page.
 */
const loadPublicProduct = cache(
  async (slug: string, productSlug: string): Promise<PublicProductDto | null> => {
    const path = `/v1/public/stores/${encodeURIComponent(slug)}/products/${encodeURIComponent(productSlug)}`;
    const result = await apiCall<PublicProductDto>(path);
    if (result.ok) return result.data;
    if (result.status === 404) return null;
    throw new Error(
      `GET ${path} failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
    );
  },
);

/** Plain-text description, trimmed to a meta-description length. Never markup. */
function metaDescription(product: PublicProductDto): string | undefined {
  const text = product.description.replace(/\s+/gu, ' ').trim();
  if (text === '') return undefined;
  return text.length <= 160 ? text : `${text.slice(0, 157)}…`;
}

export async function generateMetadata({ params }: ProductPageProps): Promise<Metadata> {
  const { slug: rawSlug, productSlug: rawProductSlug } = await params;
  const slug = parsePublicSlugParam(rawSlug);
  const productSlug = parsePublicSlugParam(rawProductSlug);
  if (slug === undefined || productSlug === undefined) return { title: 'Product not found' };
  const product = await loadPublicProduct(slug, productSlug);
  if (product === null) return { title: 'Product not found' };
  const description = metaDescription(product);
  return {
    title: product.title,
    ...(description === undefined ? {} : { description }),
    alternates: {
      canonical: `${getPublicEnv().NEXT_PUBLIC_APP_BASE_URL.replace(/\/+$/u, '')}${productPath(slug, productSlug)}`,
    },
  };
}

/**
 * Public product page (M2 design §8.3). Both path segments are validated as slugs **before** any
 * API call; anything else is `notFound()` without a database round trip.
 *
 * The acceptance gate for M2 lives in the component this renders: the page shows the asset list as
 * name, size and type text and contains **no download affordance of any kind**. The API cannot
 * supply an object key or a URL here, and nothing in this file constructs one.
 */
export default async function ProductPage({ params }: ProductPageProps) {
  const { slug: rawSlug, productSlug: rawProductSlug } = await params;
  const slug = parsePublicSlugParam(rawSlug);
  const productSlug = parsePublicSlugParam(rawProductSlug);
  if (slug === undefined || productSlug === undefined) notFound();

  const product = await loadPublicProduct(slug, productSlug);
  if (product === null) notFound();

  return (
    <section className="mx-auto max-w-page px-gutter py-12">
      <StorefrontProductDetail storeSlug={slug} product={product} />
    </section>
  );
}
