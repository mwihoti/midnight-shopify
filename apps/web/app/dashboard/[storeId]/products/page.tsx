import type {
  ProductAssetListDto,
  ProductDto,
  ProductListDto,
  StoreDto,
} from '@veilcommerce/shared';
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

import { ProductList } from '@/components/product-list';
import { apiCall } from '@/lib/api/server';
import { type AssetSummary, summarizeAssets } from '@/lib/products/assets';
import {
  PRODUCT_ERROR_MESSAGES,
  PRODUCT_LIST_PAGE_LIMIT,
  newProductPath,
  parseProductFlags,
  productsPath,
} from '@/lib/products/routes';
import { loginPath, requireUser } from '@/lib/session';
import { currencyLabel } from '@/lib/stores/currencies';
import { parseStoreIdParam, storeSettingsPath } from '@/lib/stores/routes';
import { canManageStore } from '@/lib/stores/status';

export const metadata: Metadata = { title: 'Products' };

interface ProductsPageProps {
  params: Promise<{ storeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Merchant product list (M2 design §8.1). The id must be a UUID and `GET /v1/stores/:id` must
 * answer 200, otherwise `notFound()`: another tenant's store is a 404 at the API (RLS hides the
 * row), so this page cannot leak that it exists. Banners come from the one-shot query flags the
 * server actions redirect with; there is no caching and no `revalidatePath` — every page is
 * dynamic because `apiCall` awaits `headers()`.
 */
export default async function ProductsPage({ params, searchParams }: ProductsPageProps) {
  const storeId = parseStoreIdParam((await params).storeId);
  if (storeId === undefined) notFound();

  await requireUser(productsPath(storeId));
  const flags = parseProductFlags(await searchParams);

  const storeResult = await apiCall<StoreDto>(`/v1/stores/${storeId}`);
  if (!storeResult.ok) {
    if (storeResult.status === 404) notFound();
    if (storeResult.status === 401) redirect(loginPath(productsPath(storeId)));
    throw new Error(
      `GET /v1/stores/${storeId} failed: ${storeResult.error.code} (status ${storeResult.status}, request ${storeResult.error.requestId})`,
    );
  }
  const store = storeResult.data;
  const canManage = canManageStore(store.role);

  const query = new URLSearchParams({ limit: String(PRODUCT_LIST_PAGE_LIMIT) });
  if (flags.cursor !== undefined) query.set('cursor', flags.cursor);
  const listPath = `/v1/stores/${storeId}/products?${query.toString()}`;
  const listResult = await apiCall<ProductListDto>(listPath);
  if (!listResult.ok) {
    if (listResult.status === 404) notFound();
    if (listResult.status === 401) redirect(loginPath(productsPath(storeId)));
    throw new Error(
      `GET ${listPath} failed: ${listResult.error.code} (status ${listResult.status}, request ${listResult.error.requestId})`,
    );
  }
  const { items, nextCursor } = listResult.data;
  const assetSummaries = await loadAssetSummaries(storeId, items);

  return (
    <section className="space-y-6" data-slot="product-list-page" data-store-id={store.id}>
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
            / Products
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">Products</h1>
          <p className="text-sm text-muted-foreground">
            Digital products of {store.name}. Prices are in {currencyLabel(store.currency)}; a
            product needs one verified file before it can be published.
          </p>
        </div>
        {canManage ? (
          <Button asChild>
            <Link href={newProductPath(store.id)}>New product</Link>
          </Button>
        ) : null}
      </div>

      {flags.created ? (
        <Alert variant="success" data-testid="banner-created">
          <AlertTitle>Product created</AlertTitle>
          <AlertDescription>It is a draft until you upload a file and publish it.</AlertDescription>
        </Alert>
      ) : null}
      {flags.saved ? (
        <Alert variant="success" data-testid="banner-saved">
          <AlertTitle>Saved</AlertTitle>
          <AlertDescription>The catalogue was updated.</AlertDescription>
        </Alert>
      ) : null}
      {flags.error !== undefined ? (
        <Alert variant="destructive" data-testid="banner-error">
          <AlertTitle>Could not change the product</AlertTitle>
          <AlertDescription>{PRODUCT_ERROR_MESSAGES[flags.error]}</AlertDescription>
        </Alert>
      ) : null}
      {!canManage ? (
        <Alert variant="info" data-testid="read-only-note">
          <AlertTitle>Read-only</AlertTitle>
          <AlertDescription>
            Your role in this organisation is <strong>member</strong>. Only owners and admins can
            create products, upload files or publish; the API refuses other changes (403).
          </AlertDescription>
        </Alert>
      ) : null}

      <ProductList
        storeId={store.id}
        products={items}
        assetSummaries={assetSummaries}
        canManage={canManage}
      />

      {nextCursor !== null || flags.cursor !== undefined ? (
        <nav className="flex flex-wrap gap-3" data-slot="product-pagination">
          {flags.cursor !== undefined ? (
            <Button asChild variant="outline" size="sm">
              <Link href={productsPath(store.id)}>First page</Link>
            </Button>
          ) : null}
          {nextCursor !== null ? (
            <Button asChild variant="outline" size="sm">
              <Link href={productsPath(store.id, { cursor: nextCursor })}>Next page</Link>
            </Button>
          ) : null}
        </nav>
      ) : null}

      <Card data-slot="product-list-help">
        <CardHeader>
          <CardTitle as="h2">How a product goes live</CardTitle>
          <CardDescription>
            Create the product, upload its file, wait for the server to verify the bytes, then
            publish. A published product only appears on the storefront while the store itself is
            published. Buyers see the file name, size and type — never a download link, in this
            milestone nobody can reach the bytes at all.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Files are stored privately and verified against the type you declare; this checks the
          bytes and is not a malware scan.
        </CardContent>
      </Card>
    </section>
  );
}

/**
 * One `GET …/assets` per rendered product, because `ProductDto` carries no asset count and the
 * list column reports how many files are verified (the publish precondition). The page size is
 * deliberately small for that reason. A row whose request fails — a rate limit, say — is recorded
 * as `null` and rendered as "—" rather than failing a page that is otherwise fine.
 */
async function loadAssetSummaries(
  storeId: string,
  products: readonly ProductDto[],
): Promise<ReadonlyMap<string, AssetSummary | null>> {
  const entries = await Promise.all(
    products.map(async (product): Promise<[string, AssetSummary | null]> => {
      const result = await apiCall<ProductAssetListDto>(
        `/v1/stores/${storeId}/products/${product.id}/assets`,
      );
      return [product.id, result.ok ? summarizeAssets(result.data.items) : null];
    }),
  );
  return new Map(entries);
}
