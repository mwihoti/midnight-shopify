import type { StoreListDto } from '@veilcommerce/shared';
import { Button } from '@veilcommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';

import { StoreList } from '@/components/store-list';
import { apiCall } from '@/lib/api/server';
import { requireUser } from '@/lib/session';
import { DASHBOARD_PATH, NEW_STORE_PATH } from '@/lib/stores/routes';

export const metadata: Metadata = { title: 'Stores' };

/**
 * Store list (M1 design §5.2): `GET /v1/stores` for the signed-in user, rendered by `StoreList`.
 * The layout already required a session; `requireUser` here is the memoised call and keeps the
 * page safe if it is ever mounted elsewhere. A non-401 API failure throws (error boundary) rather
 * than rendering an empty list that would read as "you have no stores".
 */
export default async function DashboardPage() {
  await requireUser(DASHBOARD_PATH);

  const result = await apiCall<StoreListDto>('/v1/stores');
  if (!result.ok) {
    throw new Error(
      `GET /v1/stores failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
    );
  }
  const stores = result.data.items;

  return (
    <section className="space-y-6" data-slot="dashboard-stores">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Stores</h1>
          <p className="text-sm text-muted-foreground">
            {stores.length === 0
              ? 'Stores you can manage or view appear here.'
              : `${stores.length} ${stores.length === 1 ? 'store' : 'stores'} across your organisations.`}
          </p>
        </div>
        {stores.length > 0 ? (
          <Button asChild>
            <Link href={NEW_STORE_PATH}>New store</Link>
          </Button>
        ) : null}
      </div>
      <StoreList stores={stores} />
    </section>
  );
}
