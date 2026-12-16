import type { StoreDto } from '@veilcommerce/shared';
import { Button } from '@veilcommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { OrderList } from '@/components/order-list';
import { apiCall } from '@/lib/api/server';
import {
  type MerchantOrderListDto,
  ORDER_LIST_PAGE_LIMIT,
  merchantOrdersPath,
  parseOrderListFlags,
} from '@/lib/orders/routes';
import { loginPath, requireUser } from '@/lib/session';
import { parseStoreIdParam, storeSettingsPath } from '@/lib/stores/routes';

export const metadata: Metadata = { title: 'Orders' };

interface OrdersPageProps {
  params: Promise<{ storeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Merchant order list (M3 design, docs/M3_DESIGN.md section 6), mirroring the merchant product
 * list (M2 design §8.1). Read-only for every role: `GET /v1/stores/:id/orders` has no
 * `assertManager` guard, because there is nothing here a `member` could change — orders are
 * written only by checkout, webhooks and the reconciliation worker.
 */
export default async function OrdersPage({ params, searchParams }: OrdersPageProps) {
  const storeId = parseStoreIdParam((await params).storeId);
  if (storeId === undefined) notFound();

  await requireUser(merchantOrdersPath(storeId));
  const flags = parseOrderListFlags(await searchParams);

  const storeResult = await apiCall<StoreDto>(`/v1/stores/${storeId}`);
  if (!storeResult.ok) {
    if (storeResult.status === 404) notFound();
    if (storeResult.status === 401) redirect(loginPath(merchantOrdersPath(storeId)));
    throw new Error(
      `GET /v1/stores/${storeId} failed: ${storeResult.error.code} (status ${storeResult.status}, request ${storeResult.error.requestId})`,
    );
  }
  const store = storeResult.data;

  const query = new URLSearchParams({ limit: String(ORDER_LIST_PAGE_LIMIT) });
  if (flags.cursor !== undefined) query.set('cursor', flags.cursor);
  const listPath = `/v1/stores/${storeId}/orders?${query.toString()}`;
  const listResult = await apiCall<MerchantOrderListDto>(listPath);
  if (!listResult.ok) {
    if (listResult.status === 404) notFound();
    if (listResult.status === 401) redirect(loginPath(merchantOrdersPath(storeId)));
    throw new Error(
      `GET ${listPath} failed: ${listResult.error.code} (status ${listResult.status}, request ${listResult.error.requestId})`,
    );
  }
  const { items, nextCursor } = listResult.data;

  return (
    <section className="space-y-6" data-slot="order-list-page" data-store-id={store.id}>
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">
          <Link href="/dashboard" className="underline-offset-4 hover:underline">
            Stores
          </Link>{' '}
          /{' '}
          <Link href={storeSettingsPath(store.id)} className="underline-offset-4 hover:underline">
            {store.name}
          </Link>{' '}
          / Orders
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">Orders</h1>
        <p className="text-sm text-muted-foreground">
          Orders placed on {store.name}&rsquo;s storefront, newest first.
        </p>
      </div>

      <OrderList orders={items} />

      {nextCursor !== null || flags.cursor !== undefined ? (
        <nav className="flex flex-wrap gap-3" data-slot="order-pagination">
          {flags.cursor !== undefined ? (
            <Button asChild variant="outline" size="sm">
              <Link href={merchantOrdersPath(store.id)}>First page</Link>
            </Button>
          ) : null}
          {nextCursor !== null ? (
            <Button asChild variant="outline" size="sm">
              <Link href={merchantOrdersPath(store.id, { cursor: nextCursor })}>Next page</Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </section>
  );
}
