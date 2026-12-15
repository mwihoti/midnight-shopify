/**
 * Product lifecycle presentation and the status transitions the edit page offers (M2 design §8.1).
 *
 * `StatusPill` in `@veilcommerce/ui` covers the order / payment / credential / refund machines
 * only, so the product status pill (`components/product-status-pill.tsx`) maps through the `Badge`
 * variants defined here, exactly as `lib/stores/status.ts` does for stores.
 *
 * The buttons below are exactly the arcs the API allows (`ALLOWED_PRODUCT_TRANSITIONS` in
 * `@veilcommerce/db`: draft -> published | archived, published -> draft | archived, archived ->
 * draft), so a merchant never meets a 409 INVALID_STATE_TRANSITION by pressing a button that is on
 * screen. Publishing has one further precondition the buttons cannot express — at least one
 * `verified` file — and the API answers 422 `{ reason: 'verified_asset_required' }` for it; that is
 * surfaced as the `needs_asset` banner, never as a throw.
 *
 * Pure; unit tested in `status.test.ts`.
 */
import {
  PRODUCT_ASSET_STATES,
  PRODUCT_STATUSES,
  type ProductAssetState,
  type ProductStatus,
  productAssetStateSchema,
  productStatusSchema,
} from '@veilcommerce/shared';
import type { BadgeVariant } from '@veilcommerce/ui';

export { PRODUCT_ASSET_STATES, PRODUCT_STATUSES };

export const PRODUCT_STATUS_LABELS: Readonly<Record<ProductStatus, string>> = {
  draft: 'Draft',
  published: 'Published',
  archived: 'Archived',
};

/**
 * One-line meaning shown next to the pill on the edit page. The address rule is stated as the API
 * enforces it (`canChangeProductSlug`: keyed on the first publication, not on the status), because
 * a product that was published and then unpublished reads `draft` and still keeps its address.
 */
export const PRODUCT_STATUS_DESCRIPTIONS: Readonly<Record<ProductStatus, string>> = {
  draft:
    'Not public. Only members of your organisation can see it; the product address can be changed until the product is published for the first time. Publishing needs at least one verified file.',
  published:
    'Public on the storefront of a published store. The product address is now fixed, so existing links keep working.',
  archived: 'Hidden from the public again; restore it as a draft to keep editing.',
};

export const PRODUCT_STATUS_BADGE_VARIANTS: Readonly<Record<ProductStatus, BadgeVariant>> = {
  draft: 'secondary',
  published: 'success',
  archived: 'outline',
};

export function isProductStatus(value: unknown): value is ProductStatus {
  return productStatusSchema.safeParse(value).success;
}

/** Label for a status string from the API; unknown values are shown as received. */
export function productStatusLabel(status: string): string {
  return isProductStatus(status) ? PRODUCT_STATUS_LABELS[status] : status;
}

/** Badge variant for a status string from the API; unknown values fall back to `outline`. */
export function productStatusBadgeVariant(status: string): BadgeVariant {
  return isProductStatus(status) ? PRODUCT_STATUS_BADGE_VARIANTS[status] : 'outline';
}

export function isProductPublished(product: { status: string }): boolean {
  return product.status === 'published';
}

// ---------------------------------------------------------------------------
// Asset verification state (M2 design §3.3)
// ---------------------------------------------------------------------------

export const PRODUCT_ASSET_STATE_LABELS: Readonly<Record<ProductAssetState, string>> = {
  pending: 'Awaiting bytes',
  verified: 'Verified',
  quarantined: 'Quarantined',
};

export const PRODUCT_ASSET_STATE_BADGE_VARIANTS: Readonly<Record<ProductAssetState, BadgeVariant>> =
  {
    pending: 'warning',
    verified: 'success',
    quarantined: 'destructive',
  };

export function isProductAssetState(value: unknown): value is ProductAssetState {
  return productAssetStateSchema.safeParse(value).success;
}

export function productAssetStateLabel(state: string): string {
  return isProductAssetState(state) ? PRODUCT_ASSET_STATE_LABELS[state] : state;
}

export function productAssetStateBadgeVariant(state: string): BadgeVariant {
  return isProductAssetState(state) ? PRODUCT_ASSET_STATE_BADGE_VARIANTS[state] : 'outline';
}

// ---------------------------------------------------------------------------
// Status actions
// ---------------------------------------------------------------------------

/** The four buttons of M2 design §8.1; `restore` is its own id so its label can differ. */
export type ProductStatusActionId = 'publish' | 'unpublish' | 'archive' | 'restore';

export interface ProductStatusAction {
  /** The action's identity and the `data-slot` suffix of its form. */
  id: ProductStatusActionId;
  /** Status the PATCH sets. */
  target: ProductStatus;
  /**
   * Button text. `Publish` is a substring of `Unpublish`, so a Playwright match on either needs
   * `{ exact: true }`; the two are never on screen together, but the trap is real.
   */
  label: string;
  /** Confirmation text rendered next to the button (no dialog, no inline script). */
  confirmation: string;
  /** `destructive` for the one that hides a public product. */
  tone: 'default' | 'outline' | 'destructive';
}

const PUBLISH: ProductStatusAction = {
  id: 'publish',
  target: 'published',
  label: 'Publish',
  confirmation:
    'Lists the product on the storefront and fixes its address for good. At least one file must be verified first; buyers see the file name, size and type but cannot download anything until they have purchased.',
  tone: 'default',
};

const UNPUBLISH: ProductStatusAction = {
  id: 'unpublish',
  target: 'draft',
  label: 'Unpublish',
  confirmation:
    'Removes the product from the storefront (visitors get a 404) and returns it to draft. The product address stays fixed: it cannot be changed once the product has been published.',
  tone: 'outline',
};

const RESTORE: ProductStatusAction = {
  id: 'restore',
  target: 'draft',
  label: 'Restore as draft',
  confirmation:
    'Brings the product back to draft so it can be edited and published again. An archived product cannot go straight back to published.',
  tone: 'outline',
};

const ARCHIVE: ProductStatusAction = {
  id: 'archive',
  target: 'archived',
  label: 'Archive',
  confirmation:
    'Hides the product from the public. Nothing is deleted — there is no delete path for a product, because sold files must keep resolving — and it can be restored as a draft later.',
  tone: 'destructive',
};

/**
 * The buttons the edit page shows for a product in `status`. An archived product offers the
 * restore-to-draft action only: `archived -> published` is not an allowed arc (the API refuses it
 * with 409), so it must be restored first and published from there.
 */
export function productStatusActions(status: ProductStatus): readonly ProductStatusAction[] {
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
export function statusForProductAction(actionId: string): ProductStatus | undefined {
  switch (actionId) {
    case 'publish':
      return 'published';
    case 'unpublish':
    case 'restore':
      return 'draft';
    case 'archive':
      return 'archived';
    default:
      return undefined;
  }
}
