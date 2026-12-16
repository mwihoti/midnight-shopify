import { formatMoney, money, type MerchantOrderDto } from '@veilcommerce/shared';
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@veilcommerce/ui';
import Link from 'next/link';

import { orderDetailPath } from '@/lib/orders/routes';

export interface OrderListProps {
  /** `GET /v1/stores/:id/orders` items; the API already scoped them to the caller's store. */
  orders: readonly MerchantOrderDto[];
}

/**
 * Merchant order table (M3 design, docs/M3_DESIGN.md section 6): status pill, total, item count
 * and created date, mirroring `ProductList` (M2 design §8.1). Read-only — nothing here writes to
 * an order; the API has no merchant mutation route for one (section 6's own header comment: writes
 * happen only through checkout, webhooks and the reconciliation worker).
 */
export function OrderList({ orders }: OrderListProps) {
  if (orders.length === 0) return <OrderListEmpty />;

  return (
    <Table data-slot="order-list" containerClassName="rounded-lg border border-border">
      <TableHeader>
        <TableRow>
          <TableHead>Order</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Items</TableHead>
          <TableHead>Total</TableHead>
          <TableHead>Placed</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {orders.map((order) => (
          <TableRow key={order.id} data-testid="order-row" data-order-id={order.id}>
            <TableCell>
              <code className="font-mono text-xs">{order.id.slice(0, 8)}</code>
            </TableCell>
            <TableCell>
              <StatusPill kind="order" status={order.status} />
            </TableCell>
            <TableCell className="tabular-nums">{order.itemCount}</TableCell>
            <TableCell className="tabular-nums">
              {formatMoney(money(order.totalMinor, order.currency))}
            </TableCell>
            <TableCell>
              {new Date(order.createdAt).toLocaleDateString('en-GB', {
                dateStyle: 'medium',
              })}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function OrderListEmpty() {
  return (
    <Card data-slot="order-list-empty" data-testid="order-list-empty">
      <CardHeader>
        <CardTitle as="h2">No orders yet</CardTitle>
        <CardDescription>
          Orders appear here once a buyer completes checkout on your storefront.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}
