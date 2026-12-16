import type { MerchantOrderDto } from '@veilcommerce/shared';
import { Button, FormField, Input } from '@veilcommerce/ui';

import {
  resolveExceptionCancelAction,
  resolveExceptionConfirmAction,
} from '@/app/dashboard/[storeId]/orders/[orderId]/actions';

export interface OrderExceptionActionsProps {
  storeId: string;
  order: Pick<MerchantOrderDto, 'id' | 'status'>;
}

/**
 * The exception-resolution action (M4 design, docs/M4_DESIGN.md §6), shown only while
 * `order.status === 'payment_exception'`. Two plain `<form>`s, following
 * `components/product-status-actions.tsx`'s one-form-per-action style:
 *
 * - "Confirm paid" posts `{ decision: 'confirm_paid', settledAmount }`. `settledAmount` is a
 *   free-text, digits-only field (the merchant types the integer base units they personally
 *   verified were received) — there is no merchant-facing route that also returns the payment
 *   attempt's `expected.amountBaseUnits` next to this order, so this field cannot be pre-filled or
 *   checked against it client-side; the API re-validates the shape regardless.
 * - "Cancel" posts `{ decision: 'cancel' }` with no other input, exactly like a status button.
 *
 * This is an explicit operator override (docs/THREAT_MODEL.md §8): the confirmation copy says so
 * plainly, the same way `ProductStatusActions` prints its own confirmation text next to each
 * button rather than behind a dialog.
 */
export function OrderExceptionActions({ storeId, order }: OrderExceptionActionsProps) {
  if (order.status !== 'payment_exception') return null;

  return (
    <div className="grid gap-6" data-slot="order-exception-actions">
      <form
        action={resolveExceptionConfirmAction}
        className="grid gap-3"
        data-slot="order-exception-confirm-form"
      >
        <input type="hidden" name="storeId" value={storeId} />
        <input type="hidden" name="orderId" value={order.id} />
        <FormField
          label="Settled amount"
          htmlFor="order-settledAmount"
          description="Integer base units only (no decimal point or currency symbol) — type exactly what you personally verified arrived on the provider's own dashboard or explorer. This marks the order paid and starts delivery; it is an operator override, not a re-check by this platform."
        >
          <Input
            name="settledAmount"
            type="text"
            inputMode="numeric"
            pattern="[0-9]+"
            autoComplete="off"
            required
            data-testid="order-settled-amount-input"
          />
        </FormField>
        <Button
          type="submit"
          variant="default"
          size="sm"
          className="justify-self-start"
          data-testid="order-confirm-paid-button"
        >
          Confirm paid
        </Button>
      </form>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <p className="text-sm text-muted-foreground sm:max-w-prose">
          Cancels the order instead: the payment attempt is marked failed and no files are
          delivered.
        </p>
        <form action={resolveExceptionCancelAction} data-slot="order-exception-cancel-form">
          <input type="hidden" name="storeId" value={storeId} />
          <input type="hidden" name="orderId" value={order.id} />
          <Button
            type="submit"
            variant="destructive"
            size="sm"
            className="shrink-0"
            data-testid="order-cancel-button"
          >
            Cancel order
          </Button>
        </form>
      </div>
    </div>
  );
}
