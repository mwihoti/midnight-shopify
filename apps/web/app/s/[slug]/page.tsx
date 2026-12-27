import type { PublicProductListDto, PublicStoreDto } from '@veilcommerce/shared';
import { Button } from '@veilcommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { type CSSProperties, cache } from 'react';

import { PreAlphaBadge } from '@/components/labels';
import { StorefrontProductGrid } from '@/components/storefront-product-grid';
import { apiCall } from '@/lib/api/server';
import { cartPath } from '@/lib/cart/routes';
import { getPublicEnv } from '@/lib/public-env';
import { SITE_NAME, storePath } from '@/lib/site';
import { currencyLabel } from '@/lib/stores/currencies';
import { parsePublicSlugParam, publicStoreUrl } from '@/lib/stores/routes';

/** Published stores and their catalogues change without a deploy; nothing here is cached. */
export const dynamic = 'force-dynamic';

interface StorefrontPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * `GET /v1/public/stores/:slug`, shared between `generateMetadata` and the page through React
 * `cache` (one API call per request). `null` for a 404: missing, draft and archived stores alike
 * (the API does not distinguish them). Other failures throw.
 */
const loadPublicStore = cache(async (slug: string): Promise<PublicStoreDto | null> => {
  const result = await apiCall<PublicStoreDto>(`/v1/public/stores/${encodeURIComponent(slug)}`);
  if (result.ok) return result.data;
  if (result.status === 404) return null;
  throw new Error(
    `GET /v1/public/stores/${slug} failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
  );
});

/**
 * `GET /v1/public/stores/:slug/products` (M2 design §7.2): published products only, keyset
 * paginated. `null` means the slug stopped resolving between the two calls, or the cursor in the
 * URL is not one this API issued (`400 VALIDATION_FAILED`) — both are `notFound()` at the call
 * site, because a hand-edited cursor is a wrong address and not an error worth an error boundary.
 */
const loadPublicProducts = cache(
  async (slug: string, cursor: string | undefined): Promise<PublicProductListDto | null> => {
    const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
    const path = `/v1/public/stores/${encodeURIComponent(slug)}/products${query}`;
    const result = await apiCall<PublicProductListDto>(path);
    if (result.ok) return result.data;
    if (result.status === 404 || result.status === 400) return null;
    throw new Error(
      `GET ${path} failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
    );
  },
);

export async function generateMetadata({ params }: StorefrontPageProps): Promise<Metadata> {
  const slug = parsePublicSlugParam((await params).slug);
  if (slug === undefined) return { title: 'Store not found' };
  const store = await loadPublicStore(slug);
  if (store === null) return { title: 'Store not found' };
  return {
    title: store.name,
    description: store.description ?? `${store.name} on ${SITE_NAME}.`,
    alternates: { canonical: publicStoreUrl(getPublicEnv().NEXT_PUBLIC_APP_BASE_URL, slug) },
  };
}

function firstParam(value: string | string[] | undefined): string | undefined {
  const found = Array.isArray(value) ? value[0] : value;
  return found === undefined || found === '' ? undefined : found;
}

/**
 * Public storefront (M1 design §5.2, M2 design §8.3): name, description, accent colour as a CSS
 * variable on the wrapper (`--store-accent`, inline `style` attribute; no inline script), the
 * published catalogue, support contact as a `mailto:` only when the merchant set one, and the
 * honest pre-alpha label.
 *
 * The M1 "Catalogue arrives in M2" badge and the "Nothing to buy yet" block are gone: this page
 * now lists real products. Every product title here is merchant-authored plain text rendered as
 * text (THREAT_MODEL T14); there is no markup path on this page at all.
 */
export default async function StorefrontPage({ params, searchParams }: StorefrontPageProps) {
  const slug = parsePublicSlugParam((await params).slug);
  if (slug === undefined) notFound();
  const cursor = firstParam((await searchParams)['cursor']);

  const store = await loadPublicStore(slug);
  if (store === null) notFound();
  const page = await loadPublicProducts(slug, cursor);
  if (page === null) notFound();

  const accent = store.themeJson.accentColor ?? 'var(--primary)';
  const style = { '--store-accent': accent } as CSSProperties;

  return (
    <div data-slot="storefront" data-store-slug={store.slug} style={style}>
      <div aria-hidden="true" className="h-2 w-full bg-(--store-accent)" />
      <section className="mx-auto max-w-page px-gutter py-16">
        <PreAlphaBadge />
        <h1 className="mt-4 text-4xl font-semibold tracking-tight" data-testid="store-name">
          {store.name}
        </h1>
        {store.description !== null && store.description !== '' ? (
          <p
            className="mt-4 max-w-prose whitespace-pre-line text-lg text-muted-foreground"
            data-testid="store-description"
          >
            {store.description}
          </p>
        ) : null}

        <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-8">
          <h2 className="text-xl font-semibold tracking-tight">Catalogue</h2>
          <div className="flex items-center gap-3">
            <p className="text-sm text-muted-foreground">
              Prices in {currencyLabel(store.currency)}
            </p>
            <Button asChild variant="outline" size="sm">
              <Link href={cartPath(store.slug)} data-testid="cart-link">
                View cart
              </Link>
            </Button>
          </div>
        </div>

        <div className="mt-6">
          <StorefrontProductGrid storeSlug={store.slug} products={page.items} />
        </div>

        {page.nextCursor === null ? null : (
          <div className="mt-6">
            <Button asChild variant="outline" size="sm">
              <Link
                href={`${storePath(store.slug)}?cursor=${encodeURIComponent(page.nextCursor)}`}
                data-testid="catalogue-next-page"
              >
                More products
              </Link>
            </Button>
          </div>
        )}

        <div className="mt-10 grid gap-6 border-t border-border pt-8 text-sm text-muted-foreground sm:grid-cols-2">
          <div className="space-y-1">
            <h2 className="font-medium text-foreground">How buying works</h2>
            <p>
              Add what you want to your cart, check out with your email, and get a fresh download
              link the moment payment clears. Links are single-use and can be refreshed from your
              order page.
            </p>
          </div>
          <div className="space-y-1">
            <h2 className="font-medium text-foreground">Support</h2>
            {store.supportEmail !== null && store.supportEmail !== '' ? (
              <p>
                <a
                  href={`mailto:${store.supportEmail}`}
                  className="font-medium text-foreground underline-offset-4 hover:underline"
                  data-testid="support-email"
                >
                  {store.supportEmail}
                </a>
              </p>
            ) : (
              <p data-testid="support-missing">
                The seller hasn&apos;t added a support contact yet.
              </p>
            )}
            <p>
              Payments settle with the seller&rsquo;s own provider. {SITE_NAME} never holds funds;
              optional purchase receipts live on the Midnight test network.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
