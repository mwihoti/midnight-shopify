import { formatMoney, money, type MerchantOrderDto, type StoreDto } from '@veilcommerce/shared';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  StatusPill,
} from '@veilcommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { OrderExceptionActions } from '@/components/order-exception-actions';
import { OrderRefundActions } from '@/components/order-refund-actions';
import { apiCall } from '@/lib/api/server';
import {
  ORDER_DETAIL_ERROR_MESSAGES,
  merchantOrdersPath,
  orderDetailPath,
  parseOrderDetailFlags,
  parseOrderIdParam,
} from '@/lib/orders/routes';
import { loginPath, requireUser } from '@/lib/session';
import { parseStoreIdParam, storeSettingsPath } from '@/lib/stores/routes';
import { canManageStore } from '@/lib/stores/status';

export const metadata: Metadata = { title: 'Order' };

interface OrderDetailPageProps {
  params: Promise<{ storeId: string; orderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Merchant order detail (M4 design, docs/M4_DESIGN.md §8): the order's own fields, its refund
 * status next to its lifecycle status, and — only when they apply and only for a manager — the
 * exception-resolution form (`payment_exception`) or the refund action buttons.
 *
 * `GET /v1/stores/:id/orders/:orderId` answers a bare `MerchantOrderDto`: unlike the buyer's own
 * order-status route, there is no merchant route that also returns the payment attempt or the
 * line items for one order, so neither is shown here — `OrderExceptionActions`'s "settled amount"
 * field is free text with a hint rather than pre-filled or checked against an expected amount,
 * exactly as docs/M4_DESIGN.md §8 anticipates as the fallback.
 */
export default async function OrderDetailPage({ params, searchParams }: OrderDetailPageProps) {
  const { storeId: rawStoreId, orderId: rawOrderId } = await params;
  const storeId = parseStoreIdParam(rawStoreId);
  const orderId = parseOrderIdParam(rawOrderId);
  if (storeId === undefined || orderId === undefined) notFound();

  const selfPath = orderDetailPath(storeId, orderId);
  await requireUser(selfPath);
  const flags = parseOrderDetailFlags(await searchParams);

  const storeResult = await apiCall<StoreDto>(`/v1/stores/${storeId}`);
  if (!storeResult.ok) {
    if (storeResult.status === 404) notFound();
    if (storeResult.status === 401) redirect(loginPath(selfPath));
    throw new Error(
      `GET /v1/stores/${storeId} failed: ${storeResult.error.code} (status ${storeResult.status}, request ${storeResult.error.requestId})`,
    );
  }
  const store = storeResult.data;

  const orderResult = await apiCall<MerchantOrderDto>(`/v1/stores/${storeId}/orders/${orderId}`);
  if (!orderResult.ok) {
    if (orderResult.status === 404) notFound();
    if (orderResult.status === 401) redirect(loginPath(selfPath));
    throw new Error(
      `GET /v1/stores/${storeId}/orders/${orderId} failed: ${orderResult.error.code} (status ${orderResult.status}, request ${orderResult.error.requestId})`,
    );
  }
  const order = orderResult.data;
  const canManage = canManageStore(store.role);
  const hasExceptionAction = order.status === 'payment_exception';
  const hasRefundAction =
    order.refundStatus === 'none' ||
    order.refundStatus === 'refund_rejected' ||
    order.refundStatus === 'refund_pending';

  return (
    <section className="space-y-6" data-slot="order-detail-page" data-order-id={order.id}>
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
          <Link href={merchantOrdersPath(store.id)} className="underline-offset-4 hover:underline">
            Orders
          </Link>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">
            Order <code className="font-mono text-lg">{order.id.slice(0, 8)}</code>
          </h1>
          <StatusPill kind="order" status={order.status} data-testid="order-detail-status-pill" />
          {order.refundStatus === 'none' ? null : (
            <StatusPill
              kind="refund"
              status={order.refundStatus}
              data-testid="order-detail-refund-pill"
            />
          )}
        </div>
      </div>

      {flags.saved ? (
        <Alert variant="success" data-testid="banner-saved">
          <AlertTitle>Saved</AlertTitle>
          <AlertDescription>The order was updated.</AlertDescription>
        </Alert>
      ) : null}
      {flags.error !== undefined ? (
        <Alert variant="destructive" data-testid="banner-error">
          <AlertTitle>Could not change the order</AlertTitle>
          <AlertDescription>{ORDER_DETAIL_ERROR_MESSAGES[flags.error]}</AlertDescription>
        </Alert>
      ) : null}
      {!canManage && (hasExceptionAction || hasRefundAction) ? (
        <Alert variant="info" data-testid="read-only-note">
