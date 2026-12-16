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
