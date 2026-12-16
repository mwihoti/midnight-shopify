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
