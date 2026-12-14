/**
 * Form state shared by the server actions and the client form components (M1 design §5.2).
 *
 * Every form follows one pattern: `useActionState(action, INITIAL_FORM_STATE)` on the client, a
 * server action `(prevState, formData) => FormState` that validates with the shared zod schema
 * first, calls the API, and either redirects or returns the errors. Field errors key on the
 * field name (`email`, `slug`, ...) so they render next to the input through `FormField`; a
 * `message` is the generic failure shown in an `Alert`. `values` carries the non-secret inputs
 * back so the form can re-fill them after a failed submit (React resets uncontrolled fields when
 * an action completes). Passwords are never echoed back.
 */
import type { ZodError } from 'zod';

import type { ApiErrorBody } from './api/server';

export type FieldErrors = Record<string, string>;

export interface FormState {
  status: 'idle' | 'error';
  /** Generic failure (not tied to one field). */
  message?: string | undefined;
  fieldErrors: FieldErrors;
  /** Non-secret inputs to re-fill. */
  values: Record<string, string>;
}

export const INITIAL_FORM_STATE: FormState = { status: 'idle', fieldErrors: {}, values: {} };

/** The string value of a form field, or `''` when absent or a file. */
export function formString(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

export function errorState(input: {
  message?: string | undefined;
  fieldErrors?: FieldErrors | undefined;
  values?: Record<string, string> | undefined;
}): FormState {
  return {
    status: 'error',
    message: input.message,
    fieldErrors: input.fieldErrors ?? {},
    values: input.values ?? {},
  };
}

/** First zod issue per top-level field, keyed by field name. */
export function zodFieldErrors(error: ZodError): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : '(root)';
    out[key] ??= issue.message;
  }
  return out;
}

/** `/slug` (fastify-type-provider-zod instancePath) or `slug` / `a.b` (handler ZodError) -> `slug`. */
export function fieldNameFromIssuePath(path: string): string {
  const trimmed = path.replace(/^\//, '');
  const first = trimmed.split(/[/.]/)[0];
  return first === undefined || first === '' ? '(root)' : first;
}

/**
 * Field errors carried by an API error envelope: `VALIDATION_FAILED` issues
 * (`details.issues[].path`) and uniqueness / state conflicts that name a field
 * (`details.field`, M1 design §3.4: `email`, `slug`). Anything else yields `{}` and the caller
 * shows `error.message` generically.
 */
export function apiFieldErrors(
  error: Pick<ApiErrorBody, 'code' | 'message' | 'details'>,
): FieldErrors {
  const out: FieldErrors = {};
  const details = error.details ?? {};
  const issues = details['issues'];
  if (Array.isArray(issues)) {
    for (const issue of issues) {
      if (typeof issue !== 'object' || issue === null) continue;
      const { path, message } = issue as { path?: unknown; message?: unknown };
      if (typeof path !== 'string' || typeof message !== 'string') continue;
      out[fieldNameFromIssuePath(path)] ??= message;
    }
  }
  const field = details['field'];
  if (typeof field === 'string' && field !== '') {
    out[field] ??= error.message;
  }
  return out;
}

/** Human message for an API failure that is not a field error. Never leaks internals. */
export function genericErrorMessage(
  status: number,
  error: Pick<ApiErrorBody, 'code' | 'message' | 'requestId'>,
): string {
  switch (error.code) {
    case 'RATE_LIMITED':
      return 'Too many attempts. Wait a minute and try again.';
    case 'UPSTREAM_UNAVAILABLE':
      return 'The service is unavailable right now. Try again shortly.';
    case 'FORBIDDEN':
      return 'You do not have permission to do that.';
    default:
      return status >= 500
        ? `Something went wrong on our side (request ${error.requestId}).`
        : `${error.message} (request ${error.requestId})`;
  }
}

export function hasFieldErrors(fieldErrors: FieldErrors): boolean {
  return Object.keys(fieldErrors).length > 0;
}
