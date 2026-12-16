import type { MerchantOrderDto } from '@veilcommerce/shared';
import { Button } from '@veilcommerce/ui';

import {
  refundConfirmAction,
  refundRejectAction,
  refundRequestAction,
} from '@/app/dashboard/[storeId]/orders/[orderId]/actions';

export interface OrderRefundActionsProps {
  storeId: string;
  order: Pick<MerchantOrderDto, 'id' | 'refundStatus'>;
}

interface RefundAction {
  id: 'request' | 'confirm' | 'reject';
  label: string;
  confirmation: string;
  tone: 'default' | 'outline' | 'destructive';
  action: (formData: FormData) => Promise<void>;
}

const REQUEST: RefundAction = {
  id: 'request',
  label: 'Request refund',
  confirmation:
    'Marks this order as a refund in progress. This records the move only — it does not move any money itself; pay the buyer back through whatever rail you used to collect payment.',
  tone: 'default',
  action: refundRequestAction,
};

const CONFIRM: RefundAction = {
  id: 'confirm',
  label: 'Confirm refund sent',
  confirmation:
    'Confirms you have paid the buyer back. This also revokes every download entitlement on this order — existing and future download links for it stop working immediately.',
  tone: 'destructive',
  action: refundConfirmAction,
};

const REJECT: RefundAction = {
  id: 'reject',
  label: 'Reject refund',
  confirmation: 'Declines the refund request. The order keeps its delivered files.',
  tone: 'outline',
  action: refundRejectAction,
};

/**
 * Refund actions (M4 design, docs/M4_DESIGN.md §6), following
 * `components/product-status-actions.tsx`'s one-form-per-action style. The buttons shown are
 * exactly the arcs `canTransitionRefund` (`@veilcommerce/shared`) allows, so a merchant never meets
 * a 409 by pressing a button on screen:
 *
 * - `none` / `refund_rejected` -> only "Request refund" (`request`).
 * - `refund_pending` -> "Confirm refund sent" (`confirm`) and "Reject" (`reject`).
 * - `refunded` -> nothing; it is terminal.
 */
export function OrderRefundActions({ storeId, order }: OrderRefundActionsProps) {
  const actions = refundActionsFor(order.refundStatus);
  if (actions.length === 0) return null;

  return (
    <ul className="grid gap-4" data-slot="order-refund-actions">
      {actions.map((refundAction) => (
        <li
          key={refundAction.id}
          className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6"
        >
          <p className="text-sm text-muted-foreground sm:max-w-prose">
            {refundAction.confirmation}
          </p>
          <form action={refundAction.action} data-slot={`order-refund-${refundAction.id}-form`}>
            <input type="hidden" name="storeId" value={storeId} />
            <input type="hidden" name="orderId" value={order.id} />
            <Button
              type="submit"
              variant={refundAction.tone}
              size="sm"
              className="shrink-0"
              data-testid={`order-refund-${refundAction.id}-button`}
            >
              {refundAction.label}
            </Button>
          </form>
        </li>
      ))}
    </ul>
  );
}

function refundActionsFor(refundStatus: string): readonly RefundAction[] {
  switch (refundStatus) {
    case 'none':
    case 'refund_rejected':
      return [REQUEST];
    case 'refund_pending':
      return [CONFIRM, REJECT];
    default:
      return [];
  }
}
