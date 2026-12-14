'use server';

/**
 * Server action behind the /register form (M1 design §5.2).
 *
 * Validates with the shared `registerBodySchema` first (same rules as the API, so the API's 400
 * is only ever a backstop), then `POST /v1/auth/register` in-process, copies the session cookie
 * into the response and redirects to the dashboard. 409 `{ field: 'email' }` and VALIDATION_FAILED
 * issues become field errors; anything else is a generic message. The password never travels back
 * to the client in the returned state.
 */
import { type RegisterResponseDto, registerBodySchema } from '@veilcommerce/shared';
import { redirect } from 'next/navigation';

import { apiCall, applySetCookies } from '@/lib/api/server';
import {
  type FormState,
  apiFieldErrors,
  errorState,
  formString,
  genericErrorMessage,
  hasFieldErrors,
  zodFieldErrors,
} from '@/lib/forms';
import { DEFAULT_AFTER_LOGIN_PATH } from '@/lib/session';

// Not exported: a 'use server' module may only export async functions.
const EMAIL_TAKEN_MESSAGE = 'An account with this email already exists.';

export async function registerAction(
  _prevState: FormState,
  formData: FormData,
): Promise<FormState> {
  const values = {
    email: formString(formData, 'email'),
    orgName: formString(formData, 'orgName'),
  };
  const parsed = registerBodySchema.safeParse({
    email: values.email,
    password: formString(formData, 'password'),
    // Empty input means "use the default" (the API derives it from the email local part).
    orgName: values.orgName.trim() === '' ? undefined : values.orgName,
  });
  if (!parsed.success) {
    return errorState({ fieldErrors: zodFieldErrors(parsed.error), values });
  }

  const result = await apiCall<RegisterResponseDto>('/v1/auth/register', {
    method: 'POST',
    body: parsed.data,
  });

  if (!result.ok) {
    const fieldErrors = apiFieldErrors(result.error);
    if (result.status === 409 && result.error.details?.['field'] === 'email') {
      fieldErrors['email'] = EMAIL_TAKEN_MESSAGE;
    }
    return errorState({
      message: hasFieldErrors(fieldErrors)
        ? undefined
        : genericErrorMessage(result.status, result.error),
      fieldErrors,
      values,
    });
  }

  await applySetCookies(result.setCookies);
  redirect(DEFAULT_AFTER_LOGIN_PATH);
}
