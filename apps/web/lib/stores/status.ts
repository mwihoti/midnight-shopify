/**
 * Store lifecycle presentation and the status transitions the settings page offers (M1 design
 * §5.2). `StatusPill` in `@veilcommerce/ui` covers the order / payment / credential / refund
 * machines only, so the store status pill (`components/store-status-pill.tsx`) maps through the
 * `Badge` variants defined here. Pure; unit tested in `status.test.ts`.
 *
 * Visibility rule (design §4.2): only a `published` store answers on `/s/[slug]`; `draft` and
 * `archived` are 404 to the public. The buttons below are exactly the arcs the API allows
 * (`ALLOWED_STORE_TRANSITIONS` in `@veilcommerce/db`: draft -> published | archived, published ->
 * draft | archived, archived -> draft), so a merchant never has to reason about the enum and
 * never meets a 409 INVALID_STATE_TRANSITION.
 */
import {
  type StoreRole,
  type StoreStatus,
  STORE_STATUSES,
  storeStatusSchema,
} from '@veilcommerce/shared';
import type { BadgeVariant } from '@veilcommerce/ui';

export { STORE_STATUSES };

export const STORE_STATUS_LABELS: Readonly<Record<StoreStatus, string>> = {
  draft: 'Draft',
  published: 'Published',
  archived: 'Archived',
};

/**
 * One-line meaning shown next to the pill on the settings page. The address rule is stated as the
 * API enforces it (`canChangeSlug`: keyed on the first publication, not on the status), because a
 * store that was published and then unpublished reads `draft` and still keeps its address.
 */
export const STORE_STATUS_DESCRIPTIONS: Readonly<Record<StoreStatus, string>> = {
  draft:
    'Not public. Only members of your organisation can see it; the storefront address can be changed until the store is published for the first time.',
  published:
    'Public at its storefront address. That address is now fixed, so existing links and the canonical URL keep working.',
  archived: 'Hidden from the public again; restore it as a draft to keep editing.',
};

export const STORE_STATUS_BADGE_VARIANTS: Readonly<Record<StoreStatus, BadgeVariant>> = {
  draft: 'secondary',
  published: 'success',
  archived: 'outline',
};

export function isStoreStatus(value: unknown): value is StoreStatus {
  return storeStatusSchema.safeParse(value).success;
}

/** Label for a status string from the API; unknown values are shown as received. */
export function storeStatusLabel(status: string): string {
  return isStoreStatus(status) ? STORE_STATUS_LABELS[status] : status;
}

/** Badge variant for a status string from the API; unknown values fall back to `outline`. */
export function storeStatusBadgeVariant(status: string): BadgeVariant {
  return isStoreStatus(status) ? STORE_STATUS_BADGE_VARIANTS[status] : 'outline';
}

export function isPublished(store: { status: string }): boolean {
  return store.status === 'published';
}

/** Owners and admins manage a store; a `member` sees it read-only (API: 403 on PATCH). */
export function canManageStore(role: StoreRole): boolean {
  return role === 'owner' || role === 'admin';
}

export interface StoreStatusAction {
  /** Form field value and the action's identity (`publish`, `unpublish`, `archive`). */
  id: 'publish' | 'unpublish' | 'archive';
  /** Status the PATCH sets. */
  target: StoreStatus;
  /** Button text. */
  label: string;
  /** Confirmation text rendered next to the button (design §5.2); plain text, no dialog. */
  confirmation: string;
  /** `destructive` for the one that hides a public store. */
  tone: 'default' | 'outline' | 'destructive';
}

const PUBLISH: StoreStatusAction = {
  id: 'publish',
  target: 'published',
  label: 'Publish',
  confirmation:
    'Makes the storefront public at its address and fixes that address for good, so existing links and the canonical URL keep working. The catalogue arrives in M2, so the page shows the store name and description only.',
  tone: 'default',
};

const UNPUBLISH: StoreStatusAction = {
  id: 'unpublish',
  target: 'draft',
  label: 'Unpublish',
  confirmation:
    'Takes the storefront offline (visitors get a 404) and returns the store to draft. The storefront address stays fixed: it cannot be changed once the store has been published.',
  tone: 'outline',
};

const RESTORE: StoreStatusAction = {
  id: 'unpublish',
  target: 'draft',
  label: 'Restore as draft',
  confirmation: 'Brings the store back to draft so it can be edited and published again.',
  tone: 'outline',
};

const ARCHIVE: StoreStatusAction = {
  id: 'archive',
  target: 'archived',
  label: 'Archive',
  confirmation:
    'Hides the store from the public and from the new-store defaults. Nothing is deleted; it can be restored as a draft later.',
  tone: 'destructive',
};

/**
 * The buttons the settings page shows for a store in `status`. An archived store offers the
 * restore-to-draft action only: `archived -> published` is not an allowed arc (the API refuses it
 * with 409), so it must be restored first and published from there.
 */
export function storeStatusActions(status: StoreStatus): readonly StoreStatusAction[] {
  switch (status) {
    case 'draft':
      return [PUBLISH, ARCHIVE];
    case 'published':
      return [UNPUBLISH, ARCHIVE];
    case 'archived':
      return [RESTORE];
  }
}

/** Target status for an action id, or `undefined` for anything that is not one of ours. */
export function statusForAction(actionId: string): StoreStatus | undefined {
  switch (actionId) {
    case 'publish':
      return 'published';
    case 'unpublish':
      return 'draft';
    case 'archive':
      return 'archived';
    default:
      return undefined;
  }
}
