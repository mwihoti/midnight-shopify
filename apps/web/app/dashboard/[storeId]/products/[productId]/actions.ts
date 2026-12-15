'use server';

/**
 * Server actions behind the product edit page (M2 design §8.1), following
 * `app/dashboard/[storeId]/settings/actions.ts`.
 *
 * `updateProductAction` is the edit form: `lib/products/form.ts` maps the FormData to a PATCH body
 * (the typed decimal becomes `priceMinor`, `''` clears the description, the slug travels only while
 * the product has never been published), `updateProductBodySchema` validates it, then
 * `PATCH /v1/stores/:id/products/:productId`. A 409 on the slug becomes a field error — "already
 * taken" for a collision, "fixed after publication" for `INVALID_STATE_TRANSITION` — and never an
 * unhandled throw. Success redirects with `?saved=1`.
 *
 * `publishProductAction`, `unpublishProductAction`, `archiveProductAction` and
 * `restoreProductAction` are the status buttons: plain form posts sending `{ status }` only. They
 * return no state; the outcome travels in the redirect (`?saved=1` or `?error=<code>`). The API's
 * `422` publish precondition — a product needs at least one `verified` file — arrives as
 * `?error=needs_asset`, whose banner says exactly that.
 *
 * `removeAssetAction` deletes a `pending` or `quarantined` upload; a `verified` version is frozen
 * and the API answers 409, which becomes `?error=conflict`.
 *
 * The currency and the publication state are re-read from the API inside the action rather than
 * taken from hidden fields, so a rewritten form cannot change the decimal exponent a price is
 * converted with or unlock a slug the API has fixed. Ids in the form are only selectors: authority
 * comes from the session cookie the API resolves.
 */
import { type ProductDto, type ProductStatus, updateProductBodySchema } from '@veilcommerce/shared';
import { redirect } from 'next/navigation';

import { apiCall } from '@/lib/api/server';
import {
  type FormState,
  apiFieldErrors,
  errorState,
  formString,
  genericErrorMessage,
  hasFieldErrors,
  zodFieldErrors,
} from '@/lib/forms';
import {
  canEditProductSlug,
  readProductForm,
  remapProductFieldErrors,
  toUpdateProductBody,
} from '@/lib/products/form';
import {
  parseAssetIdParam,
  parseProductIdParam,
  productEditPath,
  productErrorForStatus,
  productsPath,
} from '@/lib/products/routes';
import { DASHBOARD_PATH, parseStoreIdParam } from '@/lib/stores/routes';

// Not exported: a 'use server' module may only export async functions.
const SLUG_TAKEN_MESSAGE = 'A product with this slug already exists in this store.';
const SLUG_LOCKED_MESSAGE =
  'The product address is fixed once the product has been published for the first time.';
const MISSING_PRODUCT_MESSAGE = 'This product is no longer visible to you.';
const NOT_A_MANAGER_MESSAGE =
  'Only an owner or admin of the organisation can edit a product. Your role is member.';
const NEEDS_ASSET_MESSAGE =
  'This product needs at least one verified file before it can be published.';

/** Both path ids, validated here because a hidden field is not authority. */
function readIds(formData: FormData): { storeId: string; productId: string } | null {
  const storeId = parseStoreIdParam(formString(formData, 'storeId'));
  const productId = parseProductIdParam(formString(formData, 'productId'));
  if (storeId === undefined || productId === undefined) return null;
  return { storeId, productId };
}

export async function updateProductAction(
  _prevState: FormState,
  formData: FormData,
): Promise<FormState> {
  const values = readProductForm(formData);
  const ids = readIds(formData);
  if (ids === null) {
    return errorState({ message: MISSING_PRODUCT_MESSAGE, values });
  }
  const { storeId, productId } = ids;

  // The currency and the slug lock come from the API, never from the form.
  const current = await apiCall<ProductDto>(`/v1/stores/${storeId}/products/${productId}`);
  if (!current.ok) {
    return errorState({
      message:
        current.status === 404
          ? MISSING_PRODUCT_MESSAGE
          : genericErrorMessage(current.status, current.error),
      values,
    });
  }

  const mapped = toUpdateProductBody(values, {
    currency: current.data.currency,
    slugEditable: canEditProductSlug(current.data),
  });
  if (!mapped.ok) {
    return errorState({ fieldErrors: mapped.fieldErrors, values });
  }
  const parsed = updateProductBodySchema.safeParse(mapped.body);
  if (!parsed.success) {
    return errorState({ fieldErrors: zodFieldErrors(parsed.error), values });
  }

  const result = await apiCall<ProductDto>(`/v1/stores/${storeId}/products/${productId}`, {
    method: 'PATCH',
    // `updateProductBodySchema` TRANSFORMS `priceMinor` into a bigint and `JSON.stringify` throws
    // on a bigint, so the wire body is the mapper's output (minor units as a string). The parse
    // above stays as the validation backstop.
    body: mapped.body,
  });

  if (!result.ok) {
    const fieldErrors = remapProductFieldErrors(apiFieldErrors(result.error));
    if (result.status === 409 && result.error.details?.['field'] === 'slug') {
      fieldErrors['slug'] =
        result.error.code === 'INVALID_STATE_TRANSITION' ? SLUG_LOCKED_MESSAGE : SLUG_TAKEN_MESSAGE;
    }
    if (result.status === 403 && result.error.details?.['reason'] === 'manager_role_required') {
      return errorState({ message: NOT_A_MANAGER_MESSAGE, values });
    }
    if (result.status === 422) {
      return errorState({ message: NEEDS_ASSET_MESSAGE, values });
    }
    return errorState({
      message: hasFieldErrors(fieldErrors)
        ? undefined
        : result.status === 404
          ? MISSING_PRODUCT_MESSAGE
          : genericErrorMessage(result.status, result.error),
      fieldErrors,
      values,
    });
  }

  redirect(productEditPath(storeId, productId, { saved: true }));
}

/**
 * One PATCH carrying `{ status }` only. A 404 on the store or the product sends the browser back to
 * the list (or the dashboard when even the id was malformed), because the edit page would 404 too;
 * everything else stays on the page with the matching banner.
 */
async function setProductStatus(formData: FormData, status: ProductStatus): Promise<void> {
  const ids = readIds(formData);
  if (ids === null) redirect(DASHBOARD_PATH);
  const { storeId, productId } = ids;

  const result = await apiCall<ProductDto>(`/v1/stores/${storeId}/products/${productId}`, {
    method: 'PATCH',
    body: { status },
  });
  if (!result.ok) {
    if (result.status === 404) redirect(productsPath(storeId, { error: 'not_found' }));
    redirect(productEditPath(storeId, productId, { error: productErrorForStatus(result.status) }));
  }
  redirect(productEditPath(storeId, productId, { saved: true }));
}

/** `{ status: 'published' }`: needs at least one verified file, else 422 -> `?error=needs_asset`. */
export async function publishProductAction(formData: FormData): Promise<void> {
  await setProductStatus(formData, 'published');
}

/** `{ status: 'draft' }`: takes a published product off the storefront. */
export async function unpublishProductAction(formData: FormData): Promise<void> {
  await setProductStatus(formData, 'draft');
}

/** `{ status: 'archived' }`: hidden from the public; nothing is deleted (there is no delete path). */
export async function archiveProductAction(formData: FormData): Promise<void> {
  await setProductStatus(formData, 'archived');
}

/** `{ status: 'draft' }` from `archived`: restore, review, then publish from there. */
export async function restoreProductAction(formData: FormData): Promise<void> {
  await setProductStatus(formData, 'draft');
}

/**
 * `DELETE …/assets/:assetId`. Only a `pending` or `quarantined` row may go; the API answers 409 for
 * a `verified` version, which the panel's button does not offer in the first place.
 */
export async function removeAssetAction(formData: FormData): Promise<void> {
  const ids = readIds(formData);
  if (ids === null) redirect(DASHBOARD_PATH);
  const { storeId, productId } = ids;
  const assetId = parseAssetIdParam(formString(formData, 'assetId'));
  if (assetId === undefined) {
    redirect(productEditPath(storeId, productId, { error: 'not_found' }));
  }

  const result = await apiCall<null>(
    `/v1/stores/${storeId}/products/${productId}/assets/${assetId}`,
    { method: 'DELETE' },
  );
  if (!result.ok) {
    redirect(productEditPath(storeId, productId, { error: productErrorForStatus(result.status) }));
  }
  redirect(productEditPath(storeId, productId, { saved: true }));
}
