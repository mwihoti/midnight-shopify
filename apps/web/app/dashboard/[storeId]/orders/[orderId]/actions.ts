'use server';

/**
 * Server actions behind the merchant order detail page (M4 design, docs/M4_DESIGN.md §6/§8),
 * following `app/dashboard/[storeId]/products/[productId]/actions.ts`: plain `<form>` posts, no
 * client state, each sending exactly the body its API route expects. The outcome never returns a
 * value — it travels in the redirect (`?saved=1` or `?error=<code>`, `lib/orders/routes.ts`),
 * because every one of these buttons is a single, self-contained action rather than a multi-field
 * form that needs to re-fill itself after a failed submit.
 *
 * `resolveExceptionConfirmAction` / `resolveExceptionCancelAction` call
 * `POST /v1/stores/:id/orders/:orderId/exception`; only meaningful while the order is
 * `payment_exception` (409 otherwise, surfaced as `?error=conflict`). `settledAmount` is validated
 * here first (`parseSettledAmountInput`: digits only, no decimal point) so a malformed amount never
 * reaches the API as an avoidable 400 — `?error=invalid_amount` covers that case without a round
 * trip.
 *
 * `refundRequestAction` / `refundConfirmAction` / `refundRejectAction` call
 * `POST /v1/stores/:id/orders/:orderId/refund`. All five actions are manager-only
 * (`assertManager` at the API); a `member` gets 403, surfaced as `?error=forbidden`.
 */
import type { MerchantOrderDto } from '@veilcommerce/shared';
import { redirect } from 'next/navigation';

import { apiCall } from '@/lib/api/server';
import { formString } from '@/lib/forms';
import {
  orderDetailErrorForStatus,
  orderDetailPath,
  parseOrderIdParam,
  parseSettledAmountInput,
} from '@/lib/orders/routes';
import { DASHBOARD_PATH, parseStoreIdParam } from '@/lib/stores/routes';

/** Both path ids, validated here because a hidden field is not authority. */
function readIds(formData: FormData): { storeId: string; orderId: string } | null {
  const storeId = parseStoreIdParam(formString(formData, 'storeId'));
  const orderId = parseOrderIdParam(formString(formData, 'orderId'));
  if (storeId === undefined || orderId === undefined) return null;
  return { storeId, orderId };
}

async function postOrderAction(
  storeId: string,
  orderId: string,
  path: 'exception' | 'refund',
  body: unknown,
): Promise<void> {
  const result = await apiCall<MerchantOrderDto>(
    `/v1/stores/${storeId}/orders/${orderId}/${path}`,
    { method: 'POST', body },
  );
  if (!result.ok) {
    redirect(
      orderDetailPath(storeId, orderId, { error: orderDetailErrorForStatus(result.status) }),
    );
  }
  redirect(orderDetailPath(storeId, orderId, { saved: true }));
}

/** `{ decision: 'confirm_paid', settledAmount }`: the merchant's explicit operator override. */
export async function resolveExceptionConfirmAction(formData: FormData): Promise<void> {
  const ids = readIds(formData);
  if (ids === null) redirect(DASHBOARD_PATH);
  const { storeId, orderId } = ids;

  const settledAmount = parseSettledAmountInput(formString(formData, 'settledAmount'));
  if (settledAmount === undefined) {
    redirect(orderDetailPath(storeId, orderId, { error: 'invalid_amount' }));
  }

  await postOrderAction(storeId, orderId, 'exception', {
    decision: 'confirm_paid',
    settledAmount,
  });
}

/** `{ decision: 'cancel' }`. */
export async function resolveExceptionCancelAction(formData: FormData): Promise<void> {
  const ids = readIds(formData);
  if (ids === null) redirect(DASHBOARD_PATH);
  const { storeId, orderId } = ids;

  await postOrderAction(storeId, orderId, 'exception', { decision: 'cancel' });
}

/** `{ action: 'request' }`: `none`/`refund_rejected` -> `refund_pending`. */
export async function refundRequestAction(formData: FormData): Promise<void> {
  const ids = readIds(formData);
  if (ids === null) redirect(DASHBOARD_PATH);
  const { storeId, orderId } = ids;

  await postOrderAction(storeId, orderId, 'refund', { action: 'request' });
}

/** `{ action: 'confirm' }`: `refund_pending` -> `refunded`; also revokes the order's entitlements. */
export async function refundConfirmAction(formData: FormData): Promise<void> {
  const ids = readIds(formData);
  if (ids === null) redirect(DASHBOARD_PATH);
  const { storeId, orderId } = ids;

  await postOrderAction(storeId, orderId, 'refund', { action: 'confirm' });
}

/** `{ action: 'reject' }`: `refund_pending` -> `refund_rejected`. */
export async function refundRejectAction(formData: FormData): Promise<void> {
  const ids = readIds(formData);
  if (ids === null) redirect(DASHBOARD_PATH);
  const { storeId, orderId } = ids;

  await postOrderAction(storeId, orderId, 'refund', { action: 'reject' });
}
