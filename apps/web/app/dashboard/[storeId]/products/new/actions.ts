'use server';

/**
 * Server action behind the new-product form (M2 design §8.1).
 *
 * Shaped exactly like `createStoreAction`: read the FormData through a pure mapper, validate with
 * the shared `createProductBodySchema` (the same rules the API applies, so a 400 is only a
 * backstop), then `POST /v1/stores/:id/products` in-process. `409 { field: 'slug' }` becomes the
 * field error "This slug is already taken"; VALIDATION_FAILED issues map onto their fields, with
 * the API's `priceMinor` rewritten to the form's `price`; a 403 (`manager_role_required`) or
 * anything else is the generic form alert. On success the browser lands on the new product's edit
 * page with the `?created=1` banner flag.
 *
 * The store's currency decides how many decimals the typed price may carry, and it is read from
 * `GET /v1/stores/:id` rather than from a hidden field, so a rewritten form cannot change the
 * exponent the price is converted with. The store id itself is still only a selector: authority
 * comes from the session cookie the API resolves (another tenant's id is a 404 there).
 */
import { type ProductDto, type StoreDto, createProductBodySchema } from '@veilcommerce/shared';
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
import { readProductForm, remapProductFieldErrors, toCreateProductBody } from '@/lib/products/form';
import { productEditPath } from '@/lib/products/routes';
import { parseStoreIdParam } from '@/lib/stores/routes';

// Not exported: a 'use server' module may only export async functions.
const SLUG_TAKEN_MESSAGE = 'A product with this slug already exists in this store.';
const MISSING_STORE_MESSAGE = 'This store is no longer visible to you.';
const NOT_A_MANAGER_MESSAGE =
  'Only an owner or admin of the organisation can create a product. Your role is member.';

export async function createProductAction(
  _prevState: FormState,
  formData: FormData,
): Promise<FormState> {
  const values = readProductForm(formData);
  const storeId = parseStoreIdParam(formString(formData, 'storeId'));
  if (storeId === undefined) {
    return errorState({ message: MISSING_STORE_MESSAGE, values });
  }

  const store = await apiCall<StoreDto>(`/v1/stores/${storeId}`);
  if (!store.ok) {
    return errorState({
      message:
        store.status === 404
          ? MISSING_STORE_MESSAGE
          : genericErrorMessage(store.status, store.error),
      values,
    });
  }

  const mapped = toCreateProductBody(values, { currency: store.data.currency });
  if (!mapped.ok) {
    return errorState({ fieldErrors: mapped.fieldErrors, values });
  }
  const parsed = createProductBodySchema.safeParse(mapped.body);
  if (!parsed.success) {
    return errorState({ fieldErrors: zodFieldErrors(parsed.error), values });
  }

  const result = await apiCall<ProductDto>(`/v1/stores/${storeId}/products`, {
    method: 'POST',
    // `createProductBodySchema` TRANSFORMS `priceMinor` into a bigint and `JSON.stringify` throws
    // on a bigint, so the wire body is the mapper's output (minor units as a string). The parse
    // above stays as the validation backstop.
    body: mapped.body,
  });

  if (!result.ok) {
    const fieldErrors = remapProductFieldErrors(apiFieldErrors(result.error));
    if (result.status === 409 && result.error.details?.['field'] === 'slug') {
      fieldErrors['slug'] = SLUG_TAKEN_MESSAGE;
    }
    if (result.status === 403 && result.error.details?.['reason'] === 'manager_role_required') {
      return errorState({ message: NOT_A_MANAGER_MESSAGE, values });
    }
    return errorState({
      message: hasFieldErrors(fieldErrors)
        ? undefined
        : result.status === 404
          ? MISSING_STORE_MESSAGE
          : genericErrorMessage(result.status, result.error),
      fieldErrors,
      values,
    });
  }

  redirect(productEditPath(storeId, result.data.id, { created: true }));
}
