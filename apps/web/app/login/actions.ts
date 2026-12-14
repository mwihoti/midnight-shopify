'use server';

/**
 * Server action behind the /login form (M1 design §5.2).
 *
 * Validates with the shared `loginBodySchema`, then `POST /v1/auth/login` in-process, copies the
 * session cookie into the response and redirects to the `next` destination (only when
 * `safeNextPath` accepts it; `/dashboard` otherwise). The API answers 401 with one message for an
 * unknown email and a wrong password; it is shown as the generic form alert, never as a field hint.
 */
import { type LoginResponseDto, loginBodySchema } from '@veilcommerce/shared';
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
import { afterLoginPath } from '@/lib/session';

// Not exported: a 'use server' module may only export async functions. Mirrors the API's text.
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';

export async function loginAction(_prevState: FormState, formData: FormData): Promise<FormState> {
  const values = { email: formString(formData, 'email') };
  const next = formString(formData, 'next');
  const parsed = loginBodySchema.safeParse({
    email: values.email,
    password: formString(formData, 'password'),
  });
  if (!parsed.success) {
    return errorState({ fieldErrors: zodFieldErrors(parsed.error), values });
  }

  const result = await apiCall<LoginResponseDto>('/v1/auth/login', {
    method: 'POST',
    body: parsed.data,
  });

  if (!result.ok) {
    if (result.status === 401) {
      return errorState({ message: INVALID_CREDENTIALS_MESSAGE, values });
    }
    const fieldErrors = apiFieldErrors(result.error);
    return errorState({
      message: hasFieldErrors(fieldErrors)
        ? undefined
        : genericErrorMessage(result.status, result.error),
      fieldErrors,
      values,
    });
  }

  await applySetCookies(result.setCookies);
  redirect(afterLoginPath(next));
}
