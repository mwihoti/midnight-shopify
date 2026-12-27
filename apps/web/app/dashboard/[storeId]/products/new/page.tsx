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
import { notFound, redirect } from 'next/navigation';

import { PageHeader } from '@/components/page-header';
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
      <PageHeader
        title="New product"
        breadcrumbs={[
          { href: '/dashboard', label: 'Stores' },
          { href: storeSettingsPath(store.id), label: store.name },
          { href: productsPath(store.id), label: 'Products' },
          { label: 'New' },
        ]}
        description={`Saved as a draft in ${store.name}. Upload the file on the next screen, then publish when it's verified.`}
      />

      {canManage ? (
        <Card className="max-w-xl">
          <CardHeader>
            <CardTitle as="h2">Product details</CardTitle>
            <CardDescription>
              Prices are in {currencyLabel(store.currency)}, the currency you chose when creating
              this store. You can change the title, price and description later.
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
            You&apos;re a <strong>member</strong> of this workspace. Ask an owner or admin to add
            products.
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}
