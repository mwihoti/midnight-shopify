'use server';

/**
 * Server action behind the new-store form (M1 design §5.2).
 *
 * Validates with the shared `createStoreBodySchema` (same rules as the API, so a 400 is only a
 * backstop), then `POST /v1/stores` in-process. `409 { field: 'slug' }` becomes the field error
 * "This slug is already taken"; VALIDATION_FAILED issues map onto their fields; a 403
 * (`manager_role_required`) or anything else is the generic form alert. On success the browser is
 * redirected to the new store's settings page with the `?created=1` banner flag.
 */
import { type StoreDto, createStoreBodySchema } from '@veilcommerce/shared';
import { redirect } from 'next/navigation';

import { apiCall } from '@/lib/api/server';
import {
  type FormState,
  apiFieldErrors,
  errorState,
  genericErrorMessage,
  hasFieldErrors,
  zodFieldErrors,
} from '@/lib/forms';
import { readCreateStoreForm, toCreateStoreBody } from '@/lib/stores/form';
import { storeSettingsPath } from '@/lib/stores/routes';

// Not exported: a 'use server' module may only export async functions.
const SLUG_TAKEN_MESSAGE = 'This slug is already taken.';
const NOT_A_MANAGER_MESSAGE =
  'Only an owner or admin of the organisation can create a store. Your role is member.';

export async function createStoreAction(
  _prevState: FormState,
  formData: FormData,
): Promise<FormState> {
  const values = readCreateStoreForm(formData);
  const parsed = createStoreBodySchema.safeParse(toCreateStoreBody(values));
  if (!parsed.success) {
    return errorState({ fieldErrors: zodFieldErrors(parsed.error), values });
  }

  const result = await apiCall<StoreDto>('/v1/stores', { method: 'POST', body: parsed.data });

  if (!result.ok) {
    const fieldErrors = apiFieldErrors(result.error);
    if (result.status === 409 && result.error.details?.['field'] === 'slug') {
      fieldErrors['slug'] = SLUG_TAKEN_MESSAGE;
    }
    if (result.status === 403 && result.error.details?.['reason'] === 'manager_role_required') {
      return errorState({ message: NOT_A_MANAGER_MESSAGE, values });
    }
    return errorState({
      message: hasFieldErrors(fieldErrors)
        ? undefined
        : genericErrorMessage(result.status, result.error),
      fieldErrors,
      values,
    });
  }

  redirect(storeSettingsPath(result.data.id, { created: true }));
}
