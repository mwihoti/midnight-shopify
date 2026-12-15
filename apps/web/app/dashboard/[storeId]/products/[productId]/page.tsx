import type { ProductAssetListDto, ProductDto, StoreDto } from '@veilcommerce/shared';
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
} from '@veilcommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { AssetPanel } from '@/components/asset-panel';
import { ProductSettingsForm } from '@/components/product-forms';
import { ProductStatusActions } from '@/components/product-status-actions';
import { ProductStatusPill } from '@/components/product-status-pill';
import { apiCall } from '@/lib/api/server';
import { canEditProductSlug } from '@/lib/products/form';
import {
  PRODUCT_ERROR_MESSAGES,
  parseProductFlags,
  parseProductIdParam,
  productEditPath,
  productsPath,
} from '@/lib/products/routes';
import { PRODUCT_STATUS_DESCRIPTIONS, isProductPublished } from '@/lib/products/status';
import { loginPath, requireUser } from '@/lib/session';
import { productPath } from '@/lib/site';
import { parseStoreIdParam, storeSettingsPath } from '@/lib/stores/routes';
import { canManageStore, isPublished } from '@/lib/stores/status';

export const metadata: Metadata = { title: 'Product' };

interface ProductPageProps {
  params: Promise<{ storeId: string; productId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Product edit page (M2 design §8.1): the fields, the lifecycle buttons in the
 * `store-status-actions` style, and the file panel.
 *
 * Both path segments are validated before any API call, and an invisible product is `notFound()` —
 * byte-identical to a missing one, so another tenant's product cannot be probed. Outcomes of the
 * server actions arrive as one-shot query flags (`?created=1`, `?saved=1`, `?error=<code>`); the
 * API's `422` publish precondition shows as the `needs_asset` banner rather than a thrown error.
 */
export default async function ProductPage({ params, searchParams }: ProductPageProps) {
  const { storeId: rawStoreId, productId: rawProductId } = await params;
  const storeId = parseStoreIdParam(rawStoreId);
  const productId = parseProductIdParam(rawProductId);
  if (storeId === undefined || productId === undefined) notFound();

  const selfPath = productEditPath(storeId, productId);
  await requireUser(selfPath);
  const flags = parseProductFlags(await searchParams);

  const storeResult = await apiCall<StoreDto>(`/v1/stores/${storeId}`);
  if (!storeResult.ok) {
    if (storeResult.status === 404) notFound();
    if (storeResult.status === 401) redirect(loginPath(selfPath));
    throw new Error(
      `GET /v1/stores/${storeId} failed: ${storeResult.error.code} (status ${storeResult.status}, request ${storeResult.error.requestId})`,
    );
  }
  const store = storeResult.data;

  const productResult = await apiCall<ProductDto>(`/v1/stores/${storeId}/products/${productId}`);
  if (!productResult.ok) {
    if (productResult.status === 404) notFound();
    if (productResult.status === 401) redirect(loginPath(selfPath));
    throw new Error(
      `GET /v1/stores/${storeId}/products/${productId} failed: ${productResult.error.code} (status ${productResult.status}, request ${productResult.error.requestId})`,
    );
  }
  const product = productResult.data;

  // The asset list is database state and answers even when storage is unconfigured (the asset
  // ROUTES that touch bytes are the ones that 503). A failure here must not hide the product, so
  // the panel renders with an empty list and the page says so.
  const assetResult = await apiCall<ProductAssetListDto>(
    `/v1/stores/${storeId}/products/${productId}/assets`,
  );
  if (!assetResult.ok && assetResult.status === 401) redirect(loginPath(selfPath));
  const assets = assetResult.ok ? assetResult.data.items : [];

  const canManage = canManageStore(store.role);
  const live = isProductPublished(product) && isPublished(store);

  return (
    <section
      className="space-y-6"
      data-slot="product-settings"
      data-store-id={store.id}
      data-product-id={product.id}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">
            <Link href="/dashboard" className="underline-offset-4 hover:underline">
              Stores
            </Link>{' '}
            /{' '}
            <Link href={storeSettingsPath(store.id)} className="underline-offset-4 hover:underline">
              {store.name}
            </Link>{' '}
            /{' '}
            <Link href={productsPath(store.id)} className="underline-offset-4 hover:underline">
              Products
            </Link>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{product.title}</h1>
            <ProductStatusPill status={product.status} />
          </div>
          <p className="text-sm text-muted-foreground">
            {PRODUCT_STATUS_DESCRIPTIONS[product.status]}
          </p>
        </div>
        {live ? (
          <Button asChild variant="outline">
            <Link href={productPath(store.slug, product.slug)}>View on storefront</Link>
          </Button>
        ) : null}
      </div>

      {flags.created ? (
        <Alert variant="success" data-testid="banner-created">
          <AlertTitle>Product created</AlertTitle>
          <AlertDescription>
            Upload the file buyers will receive. Once the server reports it as verified you can
            publish the product.
          </AlertDescription>
        </Alert>
      ) : null}
      {flags.saved ? (
        <Alert variant="success" data-testid="banner-saved">
          <AlertTitle>Saved</AlertTitle>
          <AlertDescription>The product was updated.</AlertDescription>
        </Alert>
      ) : null}
      {flags.error !== undefined ? (
        <Alert variant="destructive" data-testid="banner-error">
          <AlertTitle>Could not change the product</AlertTitle>
          <AlertDescription>{PRODUCT_ERROR_MESSAGES[flags.error]}</AlertDescription>
        </Alert>
      ) : null}
      {!assetResult.ok ? (
        <Alert variant="warning" data-testid="asset-list-unavailable">
          <AlertTitle>Files could not be listed</AlertTitle>
          <AlertDescription>
            The file list did not load (status {assetResult.status}). Reload the page; the product
            itself is unaffected.
          </AlertDescription>
        </Alert>
      ) : null}
      {!canManage ? (
        <Alert variant="info" data-testid="read-only-note">
          <AlertTitle>Read-only</AlertTitle>
          <AlertDescription>
            Your role in this organisation is <strong>member</strong>. Only owners and admins can
            edit a product, upload files or publish; the API refuses other changes (403).
          </AlertDescription>
        </Alert>
      ) : null}
      {isProductPublished(product) && !isPublished(store) ? (
        <Alert variant="info" data-testid="store-not-published">
          <AlertTitle>The store is not published</AlertTitle>
          <AlertDescription>
            This product is published, but{' '}
            <Link href={storeSettingsPath(store.id)} className="underline underline-offset-4">
              {store.name}
            </Link>{' '}
            is not, so the storefront answers 404 and nobody can see it yet.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle as="h2">Details</CardTitle>
              <CardDescription>
                Title, price, description and the product address. Prices are in {product.currency};
                the currency comes from the store and cannot be changed here.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ProductSettingsForm
                storeId={store.id}
                product={product}
                canManage={canManage}
                slugEditable={canEditProductSlug(product)}
              />
            </CardContent>
          </Card>

          <AssetPanel
            storeId={store.id}
            productId={product.id}
            assets={assets}
            canManage={canManage}
          />
        </div>

        <div className="space-y-6">
          <Card data-slot="product-status">
            <CardHeader>
              <CardTitle as="h2">Status</CardTitle>
              <CardDescription>
                Each button posts one change through its own action. Publishing needs at least one
                verified file; there is no delete path for a product, only archiving.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {canManage ? (
                <ProductStatusActions storeId={store.id} product={product} />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Publishing and archiving are reserved for owners and admins.
                </p>
              )}
            </CardContent>
          </Card>

          <Card data-slot="product-facts">
            <CardHeader>
              <CardTitle as="h2">Address and history</CardTitle>
              <CardDescription>
                {canEditProductSlug(product)
                  ? 'The address can still be changed: this product has never been published.'
                  : 'The address is fixed: the product has been published before.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <code
                className="block break-all rounded-md bg-muted px-2 py-1 font-mono text-xs"
                data-testid="product-public-path"
              >
                {productPath(store.slug, product.slug)}
              </code>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-muted-foreground">
                <dt>Published</dt>
                <dd data-testid="published-at">
                  {product.publishedAt === null
                    ? 'never'
                    : `${new Date(product.publishedAt).toISOString().replace('T', ' ').slice(0, 16)} UTC`}
                </dd>
                <dt>Created</dt>
                <dd>{product.createdAt.slice(0, 10)}</dd>
                <dt>Updated</dt>
                <dd>{product.updatedAt.slice(0, 10)}</dd>
              </dl>
            </CardContent>
          </Card>
        </div>
      </div>
    </section>
  );
}
