import type { StoreDto } from '@veilcommerce/shared';
import { Button } from '@veilcommerce/ui';

import {
  archiveAction,
  publishAction,
  unpublishAction,
} from '@/app/dashboard/[storeId]/settings/actions';
import { type StoreStatusAction, storeStatusActions } from '@/lib/stores/status';

const ACTIONS = {
  publish: publishAction,
  unpublish: unpublishAction,
  archive: archiveAction,
} satisfies Record<StoreStatusAction['id'], (formData: FormData) => Promise<void>>;

export interface StoreStatusActionsProps {
  store: Pick<StoreDto, 'id' | 'status'>;
}

/**
 * Publish / Unpublish / Archive buttons (M1 design §5.2): one plain `<form>` per action posting
 * `{ status }` through its own server action, with the confirmation text printed next to the
 * button (no dialog, no inline script). Server component; the outcome comes back as a query flag
 * on the settings page. Only rendered for owners and admins (the API answers 403 to members).
 */
export function StoreStatusActions({ store }: StoreStatusActionsProps) {
  return (
    <ul className="grid gap-4" data-slot="store-status-actions">
      {storeStatusActions(store.status).map((action) => (
        <li
          key={action.id}
          className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6"
        >
          <p className="text-sm text-muted-foreground sm:max-w-prose">{action.confirmation}</p>
          <form action={ACTIONS[action.id]} data-slot={`store-${action.id}-form`}>
            <input type="hidden" name="storeId" value={store.id} />
            <Button type="submit" variant={action.tone} size="sm" className="shrink-0">
              {action.label}
            </Button>
          </form>
        </li>
      ))}
    </ul>
  );
}
