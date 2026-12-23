'use server';

/**
 * Server actions behind the merchant payment-accounts page (M3 API, UI closed in M6).
 *
 * `createPaymentAccountAction` is the form: `lib/payments/form.ts` maps the FormData to a POST
 * body (provider-specific `settlementConfig`; `apiKey` never echoed back),
 * `createPaymentAccountBodySchema` validates it, then `POST /v1/stores/:id/payment-accounts`
 * in-process. The row is created `pending`; activation is its own button.
 *
 * `activateAccountAction` / `disableAccountAction` are plain form posts sending
 * `{ status }` only; the outcome travels in the redirect (`?saved=1` / `?error=<code>`,
 * `lib/payments/routes.ts`). A 409 on activation is the one-active-account-per-provider rule.
 */
import {
  type PaymentAccountDto,
  createPaymentAccountBodySchema,
  uuidSchema,
} from '@veilcommerce/shared';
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
import { readPaymentAccountForm, toCreatePaymentAccountBody } from '@/lib/payments/form';
import { paymentAccountsPath, paymentsErrorForStatus } from '@/lib/payments/routes';
import { DASHBOARD_PATH, parseStoreIdParam } from '@/lib/stores/routes';

// Not exported: a 'use server' module may only export async functions.
const MISSING_STORE_MESSAGE = 'This store is no longer visible to you.';

/**
 * The schema and the API name the union ('settlementConfig'); the form renders per-provider
 * fields, none keyed by that name - an error left under it would be invisible. The mapper's own
 * checks make this rare, so one generic line on the ref field keeps it visible without guessing.
 */
function remapSettlementConfigError(fieldErrors: Record<string, string>): Record<string, string> {
  if (!('settlementConfig' in fieldErrors)) return fieldErrors;
  const remapped = { ...fieldErrors };
  remapped['externalAccountRef'] ??=
    remapped['settlementConfig'] ?? 'The provider settings were refused.';
  delete remapped['settlementConfig'];
  return remapped;
}

export async function createPaymentAccountAction(
  _prevState: FormState,
  formData: FormData,
): Promise<FormState> {
  const storeId = parseStoreIdParam(formString(formData, 'storeId'));
  const read = readPaymentAccountForm(formData);
  if (storeId === undefined) {
    return errorState({ message: MISSING_STORE_MESSAGE, values: read.values });
  }

  const mapped = toCreatePaymentAccountBody(read);
  if (!mapped.ok) {
    return errorState({ fieldErrors: mapped.fieldErrors, values: read.values });
  }
  const parsed = createPaymentAccountBodySchema.safeParse(mapped.body);
  if (!parsed.success) {
    return errorState({
      fieldErrors: remapSettlementConfigError(zodFieldErrors(parsed.error)),
      values: read.values,
    });
  }

  const result = await apiCall<PaymentAccountDto>(`/v1/stores/${storeId}/payment-accounts`, {
    method: 'POST',
    body: parsed.data,
  });

  if (!result.ok) {
    const fieldErrors = remapSettlementConfigError(apiFieldErrors(result.error));
    return errorState({
      message: hasFieldErrors(fieldErrors)
        ? undefined
        : result.status === 404
          ? MISSING_STORE_MESSAGE
          : genericErrorMessage(result.status, result.error),
      fieldErrors,
      values: read.values,
    });
  }

  redirect(paymentAccountsPath(storeId, { created: true }));
}

async function setAccountStatus(formData: FormData, status: 'active' | 'disabled'): Promise<void> {
  const storeId = parseStoreIdParam(formString(formData, 'storeId'));
  if (storeId === undefined) redirect(DASHBOARD_PATH);
  const accountId = uuidSchema.safeParse(formString(formData, 'accountId'));
  if (!accountId.success) redirect(paymentAccountsPath(storeId, { error: 'not_found' }));

  const result = await apiCall<PaymentAccountDto>(
    `/v1/stores/${storeId}/payment-accounts/${accountId.data}`,
    { method: 'PATCH', body: { status } },
  );
  if (!result.ok) {
    redirect(paymentAccountsPath(storeId, { error: paymentsErrorForStatus(result.status) }));
  }
  redirect(paymentAccountsPath(storeId, { saved: true }));
}

/** `{ status: 'active' }`: checkout accepts this provider. One active account per provider (409). */
export async function activateAccountAction(formData: FormData): Promise<void> {
  await setAccountStatus(formData, 'active');
}

/** `{ status: 'disabled' }`: checkout stops offering this provider; nothing is deleted. */
export async function disableAccountAction(formData: FormData): Promise<void> {
  await setAccountStatus(formData, 'disabled');
}
