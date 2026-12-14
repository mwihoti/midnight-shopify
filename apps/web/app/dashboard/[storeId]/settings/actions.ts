'use server';

/**
 * Server actions behind the store settings page (M1 design §5.2).
 *
 * `updateAction` is the settings form: `lib/stores/form.ts` maps the FormData to a PATCH body
 * (`''` -> `null`, accent colour normalised, slug only while the store has never been published),
 * `updateStoreBodySchema`
 * validates it, then `PATCH /v1/stores/:id` in-process. 409 `{ field: 'slug' }` and
 * VALIDATION_FAILED issues become field errors; 403 (member role) is the generic alert; success
 * redirects to the page with `?saved=1`.
 *
 * `publishAction`, `unpublishAction` and `archiveAction` are the status buttons: plain form posts
 * (no client state), each sending `{ status }` only. They never return a state; the outcome
 * travels in the redirect (`?saved=1` or `?error=<code>`, `lib/stores/routes.ts`).
 *
 * The store id comes from a hidden field and is validated as a UUID here; authority comes from
 * the session cookie the API resolves, never from the id (another tenant's id is a 404 there).
 */
import { type StoreDto, type StoreStatus, updateStoreBodySchema } from '@veilcommerce/shared';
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
import { canEditSlug, readStoreSettingsForm, toUpdateStoreBody } from '@/lib/stores/form';
import {
  DASHBOARD_PATH,
  parseStoreIdParam,
  settingsErrorForStatus,
  storeSettingsPath,
} from '@/lib/stores/routes';

// Not exported: a 'use server' module may only export async functions.
const SLUG_TAKEN_MESSAGE = 'This slug is already taken.';
const SLUG_LOCKED_MESSAGE = 'The storefront address is fixed once the store has been published.';
const MISSING_STORE_MESSAGE = 'This store is no longer visible to you.';

export async function updateAction(_prevState: FormState, formData: FormData): Promise<FormState> {
  const storeId = parseStoreIdParam(formString(formData, 'storeId'));
  const currentPublishedAt = formString(formData, 'currentPublishedAt');
  const values = readStoreSettingsForm(formData);
  if (storeId === undefined) {
    return errorState({ message: MISSING_STORE_MESSAGE, values });
  }

  // The lock is re-applied on the server from the `published_at` the page rendered with; the API is
  // the final authority (409 INVALID_STATE_TRANSITION) if that value went stale meanwhile. An absent
  // or empty field means "never published", which is also the safe reading of a tampered form: the
  // API refuses the slug change anyway.
  const slugEditable = canEditSlug({
    publishedAt: currentPublishedAt === '' ? null : currentPublishedAt,
  });
  const mapped = toUpdateStoreBody(values, { slugEditable });
  if (!mapped.ok) {
    return errorState({ fieldErrors: mapped.fieldErrors, values });
  }
  const parsed = updateStoreBodySchema.safeParse(mapped.body);
  if (!parsed.success) {
    return errorState({ fieldErrors: zodFieldErrors(parsed.error), values });
  }

  const result = await apiCall<StoreDto>(`/v1/stores/${storeId}`, {
    method: 'PATCH',
    body: parsed.data,
  });

  if (!result.ok) {
    const fieldErrors = apiFieldErrors(result.error);
    if (result.status === 409 && result.error.details?.['field'] === 'slug') {
      fieldErrors['slug'] =
        result.error.code === 'INVALID_STATE_TRANSITION' ? SLUG_LOCKED_MESSAGE : SLUG_TAKEN_MESSAGE;
    }
    if ('themeJson' in fieldErrors) {
      // The API names the token; the form names the field.
      fieldErrors['accentColor'] ??= fieldErrors['themeJson'] ?? 'Invalid accent colour.';
      delete fieldErrors['themeJson'];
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

  redirect(storeSettingsPath(storeId, { saved: true }));
}

async function setStatus(formData: FormData, status: StoreStatus): Promise<void> {
  const storeId = parseStoreIdParam(formString(formData, 'storeId'));
  if (storeId === undefined) redirect(DASHBOARD_PATH);

  const result = await apiCall<StoreDto>(`/v1/stores/${storeId}`, {
    method: 'PATCH',
    body: { status },
  });
  if (!result.ok) {
    if (result.status === 404) redirect(DASHBOARD_PATH);
    redirect(storeSettingsPath(storeId, { error: settingsErrorForStatus(result.status) }));
  }
  redirect(storeSettingsPath(storeId, { saved: true }));
}

/** `{ status: 'published' }`: the storefront goes live at `/s/<slug>` and the slug locks. */
export async function publishAction(formData: FormData): Promise<void> {
  await setStatus(formData, 'published');
}

/** `{ status: 'draft' }`: takes a published store offline, or restores an archived one. */
export async function unpublishAction(formData: FormData): Promise<void> {
  await setStatus(formData, 'draft');
}

/** `{ status: 'archived' }`: hidden from the public; nothing is deleted. */
export async function archiveAction(formData: FormData): Promise<void> {
  await setStatus(formData, 'archived');
}
