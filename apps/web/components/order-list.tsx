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
 * Merchant order table (M3 design, docs/M3_DESIGN.md section 6; the row link to the detail page is
 * M4, docs/M4_DESIGN.md §8), mirroring `ProductList` (M2 design §8.1). The list itself is still
 * read-only — nothing here writes to an order — but each row now links to
 * `/dashboard/<storeId>/orders/<orderId>`, where the exception-resolution and refund actions live.
 */
export function OrderList({ orders }: OrderListProps) {
  if (orders.length === 0) return <OrderListEmpty />;

  return (
    <Table data-slot="order-list" containerClassName="rounded-lg border border-border">
      <TableHeader>
        <TableRow>
          <TableHead>Order</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Refund</TableHead>
          <TableHead>Items</TableHead>
          <TableHead>Total</TableHead>
          <TableHead>Placed</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {orders.map((order) => (
          <TableRow key={order.id} data-testid="order-row" data-order-id={order.id}>
            <TableCell>
              <Link
                href={orderDetailPath(order.storeId, order.id)}
                className="font-mono text-xs underline-offset-4 hover:underline"
              >
                {order.id.slice(0, 8)}
              </Link>
            </TableCell>
            <TableCell>
              <StatusPill kind="order" status={order.status} />
            </TableCell>
            <TableCell>
              {order.refundStatus === 'none' ? (
                <span className="text-xs text-muted-foreground">—</span>
              ) : (
                <StatusPill kind="refund" status={order.refundStatus} />
              )}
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
