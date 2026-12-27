import type { StoreDto } from '@veilcommerce/shared';
import {
  Button,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@veilcommerce/ui';
import { Store } from 'lucide-react';
import Link from 'next/link';

import { StoreStatusPill } from '@/components/store-status-pill';
import { merchantOrdersPath } from '@/lib/orders/routes';
import { paymentAccountsPath } from '@/lib/payments/routes';
import { storePath } from '@/lib/site';
import { currencyLabel } from '@/lib/stores/currencies';
import { NEW_STORE_PATH, storeSettingsPath } from '@/lib/stores/routes';
import { isPublished } from '@/lib/stores/status';

export interface StoreListProps {
  /** `GET /v1/stores` items; the API already scoped them to the caller's organisations. */
  stores: readonly StoreDto[];
}

/**
 * Store table for /dashboard (M1 design §5.2): name, slug, status pill, currency, the caller's
 * role, a settings link and, for published stores, the public storefront link. Server component;
 * the empty state points at the new-store form.
 */
export function StoreList({ stores }: StoreListProps) {
  if (stores.length === 0) return <StoreListEmpty />;

  return (
    <Table data-slot="store-list" containerClassName="rounded-lg border border-border">
      <TableHeader>
        <TableRow>
          <TableHead>Store</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Currency</TableHead>
          <TableHead>Role</TableHead>
          <TableHead className="text-right">Manage</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {stores.map((store) => (
          <TableRow key={store.id} data-testid="store-row" data-store-id={store.id}>
            <TableCell>
              <div className="flex flex-col gap-0.5">
                <Link
                  href={storeSettingsPath(store.id)}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {store.name}
                </Link>
                <code className="font-mono text-xs text-muted-foreground">/s/{store.slug}</code>
              </div>
            </TableCell>
            <TableCell>
              <StoreStatusPill status={store.status} />
            </TableCell>
            <TableCell title={currencyLabel(store.currency)}>{store.currency}</TableCell>
            <TableCell className="capitalize">{store.role}</TableCell>
            <TableCell className="text-right">
              <div className="flex flex-wrap justify-end gap-1.5">
                <Button asChild variant="outline" size="sm">
                  <Link href={storeSettingsPath(store.id)}>Settings</Link>
                </Button>
                <Button asChild variant="outline" size="sm">
                  <Link href={merchantOrdersPath(store.id)}>Orders</Link>
                </Button>
                <Button asChild variant="outline" size="sm">
                  <Link href={paymentAccountsPath(store.id)}>Payments</Link>
                </Button>
                {isPublished(store) ? (
                  <Button asChild variant="ghost" size="sm">
                    <Link href={storePath(store.slug)}>
                      View storefront
                    </Link>
                  </Button>
                ) : null}
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function StoreListEmpty() {
  return (
    <EmptyState
      data-slot="store-list-empty"
      data-testid="store-list-empty"
      className="max-w-xl"
      icon={<Store />}
      title="No stores yet"
      description="A store is your own storefront at /s/your-shop. It starts as a private draft; add a file and publish it when you're ready to share the link."
      action={
        <Button asChild>
          <Link href={NEW_STORE_PATH}>Create your first store</Link>
        </Button>
      }
    />
  );
}
