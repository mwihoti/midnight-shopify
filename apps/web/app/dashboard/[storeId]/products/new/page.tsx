import type { StoreDto } from '@veilcommerce/shared';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@veilcommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { NewProductForm } from '@/components/product-forms';
import { apiCall } from '@/lib/api/server';
import { newProductPath, productsPath } from '@/lib/products/routes';
import { loginPath, requireUser } from '@/lib/session';
import { currencyLabel } from '@/lib/stores/currencies';
import { parseStoreIdParam, storeSettingsPath } from '@/lib/stores/routes';
import { canManageStore } from '@/lib/stores/status';

export const metadata: Metadata = { title: 'New product' };

interface NewProductPageProps {
  params: Promise<{ storeId: string }>;
}

/**
 * Create a product (M2 design §8.1): title, slug (pre-filled from the title on the client), price
 * and a plain-text description. The server action validates with `createProductBodySchema` and
 * calls `POST /v1/stores/:id/products`; the product starts as a draft with no files, and the
 * browser lands on its edit page to upload one.
 *
 * The store is fetched first for its currency — the price is typed as a decimal and the currency
 * decides how many decimals it may carry — and for the caller's role.
 */
export default async function NewProductPage({ params }: NewProductPageProps) {
  const storeId = parseStoreIdParam((await params).storeId);
  if (storeId === undefined) notFound();

  await requireUser(newProductPath(storeId));

  const result = await apiCall<StoreDto>(`/v1/stores/${storeId}`);
  if (!result.ok) {
    if (result.status === 404) notFound();
    if (result.status === 401) redirect(loginPath(newProductPath(storeId)));
    throw new Error(
      `GET /v1/stores/${storeId} failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
    );
  }
  const store = result.data;
  const canManage = canManageStore(store.role);

  return (
    <section className="space-y-6" data-slot="new-product" data-store-id={store.id}>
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
          </Link>{' '}
          / New
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">New product</h1>
        <p className="text-sm text-muted-foreground">
          The product is created in {store.name} as a draft that only your organisation can see.
          Upload its file on the next page; publishing needs one verified file.
        </p>
      </div>

      {canManage ? (
        <Card className="max-w-xl">
          <CardHeader>
            <CardTitle as="h2">Product details</CardTitle>
            <CardDescription>
              Prices are in {currencyLabel(store.currency)} — the store currency is fixed at
              creation, so a product cannot be priced in anything else. The description is plain
              text and is shown to buyers as text.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <NewProductForm storeId={store.id} currency={store.currency} />
          </CardContent>
        </Card>
      ) : (
        <Alert variant="info" data-testid="read-only-note">
          <AlertTitle>Read-only</AlertTitle>
          <AlertDescription>
            Your role in this organisation is <strong>member</strong>. Only owners and admins can
            create a product; the API refuses it with 403.
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}
