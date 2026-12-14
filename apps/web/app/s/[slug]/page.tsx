import type { PublicStoreDto } from '@veilcommerce/shared';
import { Badge } from '@veilcommerce/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { type CSSProperties, cache } from 'react';

import { PreAlphaBadge } from '@/components/labels';
import { apiCall } from '@/lib/api/server';
import { getPublicEnv } from '@/lib/public-env';
import { SITE_NAME } from '@/lib/site';
import { currencyLabel } from '@/lib/stores/currencies';
import { parsePublicSlugParam, publicStoreUrl } from '@/lib/stores/routes';

/** Published stores change without a deploy; nothing here is cached in M1 (design §5.2). */
export const dynamic = 'force-dynamic';

interface StorefrontPageProps {
  params: Promise<{ slug: string }>;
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

/**
 * Public storefront shell (M1 design §5.2): name, description, accent colour as a CSS variable on
 * the wrapper (`--store-accent`, inline `style` attribute; no inline script), support contact as a
 * `mailto:` only when the merchant set one, and the honest labels: the catalogue arrives in M2,
 * the whole thing is pre-alpha on testnet. Uses the root layout (site header and footer) in M1.
 */
export default async function StorefrontPage({ params }: StorefrontPageProps) {
  const slug = parsePublicSlugParam((await params).slug);
  if (slug === undefined) notFound();
  const store = await loadPublicStore(slug);
  if (store === null) notFound();

  const accent = store.themeJson.accentColor ?? 'var(--primary)';
  const style = { '--store-accent': accent } as CSSProperties;

  return (
    <div data-slot="storefront" data-store-slug={store.slug} style={style}>
      <div aria-hidden="true" className="h-2 w-full bg-(--store-accent)" />
      <section className="mx-auto max-w-page px-gutter py-16">
        <div className="flex flex-wrap items-center gap-2">
          <PreAlphaBadge />
          <Badge variant="outline" data-testid="catalogue-badge">
            Catalogue arrives in M2
          </Badge>
        </div>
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

        <div className="mt-10 grid gap-6 border-t border-border pt-8 text-sm text-muted-foreground sm:grid-cols-2">
          <div className="space-y-1">
            <h2 className="font-medium text-foreground">What you can do here today</h2>
            <p>
              Nothing to buy yet: products, cart and checkout arrive in M2 and M3. This page proves
              the store is published at its address.
            </p>
            <p>Prices will be shown in {currencyLabel(store.currency)}.</p>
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
              <p data-testid="support-missing">The merchant has not published a support contact.</p>
            )}
            <p>
              Payments settle with the merchant&rsquo;s own payment provider; {SITE_NAME} never
              holds funds. Purchase entitlements will be carried on the Midnight test network (M5).
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
