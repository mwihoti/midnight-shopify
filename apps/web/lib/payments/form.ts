/**
 * FormData -> `POST /v1/stores/:id/payment-accounts` body mapping for the payments page, pure so
 * it can be unit tested (`form.test.ts`). The shared zod schema (`createPaymentAccountBodySchema`)
 * is the authority; this layer only shapes the per-provider `settlementConfig` and produces
 * field-keyed errors for the fields the form actually renders.
 *
 * `apiKey` is returned separately from `values`: the re-fill values flow back to the client after
 * a failed submit and must never echo a secret (`lib/forms.ts`'s rule).
 */
import type { CreatePaymentAccountBody } from '@veilcommerce/shared';

import { type FieldErrors, formString } from '../forms';

/**
 * Providers the form offers: the checkout-capable set minus `fake`, which needs no account row
 * (`apps/api/src/payments.ts`) and is refused outside non-production anyway. `coinbase`/`btcpay`
 * are in the DB enum but have no adapter yet, so offering them would only manufacture dead rows.
 */
export const MERCHANT_PROVIDER_IDS = ['hushh', 'request-network', 'onchain-watcher'] as const;
export type MerchantProviderId = (typeof MERCHANT_PROVIDER_IDS)[number];

export const PROVIDER_LABELS: Readonly<Record<MerchantProviderId, string>> = {
  hushh: 'Hushh (NIGHT, shielded)',
  'request-network': 'Request Network (USDC invoices)',
  'onchain-watcher': 'On-chain watcher (direct USDC transfer)',
};

export function isMerchantProviderId(value: string): value is MerchantProviderId {
  return (MERCHANT_PROVIDER_IDS as readonly string[]).includes(value);
}

// A type alias, not an interface: aliases get TypeScript's implicit index signature, so this
// stays assignable to FormState's `values: Record<string, string>`.
export type PaymentAccountFormValues = {
  provider: string;
  externalAccountRef: string;
  /** request-network / onchain-watcher */
  payeeAddress: string;
  /** hushh */
  recipient: string;
  nightPerCurrencyUnit: string;
  displayName: string;
};

export interface PaymentAccountFormRead {
  values: PaymentAccountFormValues;
  /** Write-only; kept out of `values` so a failed submit never echoes it back. */
  apiKey: string;
}

export function readPaymentAccountForm(formData: FormData): PaymentAccountFormRead {
  return {
    values: {
      provider: formString(formData, 'provider'),
      externalAccountRef: formString(formData, 'externalAccountRef').trim(),
      payeeAddress: formString(formData, 'payeeAddress').trim(),
      recipient: formString(formData, 'recipient').trim(),
      nightPerCurrencyUnit: formString(formData, 'nightPerCurrencyUnit').trim(),
      displayName: formString(formData, 'displayName').trim(),
    },
    apiKey: formString(formData, 'apiKey').trim(),
  };
}

export type MappedCreateBody =
  { ok: true; body: CreatePaymentAccountBody } | { ok: false; fieldErrors: FieldErrors };

/**
 * Shape the provider-specific `settlementConfig`. Only the fields the selected provider needs are
 * read; stray values from a previous provider selection are dropped (the union is strictObject).
 */
export function toCreatePaymentAccountBody(read: PaymentAccountFormRead): MappedCreateBody {
  const { values, apiKey } = read;
  const fieldErrors: FieldErrors = {};

  if (!isMerchantProviderId(values.provider)) {
    return { ok: false, fieldErrors: { provider: 'Choose a payment provider.' } };
  }
  if (values.externalAccountRef === '') {
    fieldErrors['externalAccountRef'] = 'The provider account reference is required.';
  }

  let settlementConfig: CreatePaymentAccountBody['settlementConfig'];
  if (values.provider === 'hushh') {
    if (values.recipient === '') {
      fieldErrors['recipient'] = 'The Hushh recipient is required.';
    }
    if (values.nightPerCurrencyUnit === '') {
      fieldErrors['nightPerCurrencyUnit'] = 'The NIGHT conversion rate is required.';
    } else if (!/^\d+(\.\d+)?$/.test(values.nightPerCurrencyUnit)) {
      fieldErrors['nightPerCurrencyUnit'] = 'Use a plain decimal number, like 2 or 0.5.';
    } else if (!/[1-9]/.test(values.nightPerCurrencyUnit)) {
      // Zero passes every schema but makes the Hushh quote throw at checkout time
      // (packages/payments-hushh parseDecimalRate): every buyer payment would fail, with nothing
      // on this page hinting why. Refuse it where the merchant can still fix it.
      fieldErrors['nightPerCurrencyUnit'] = 'The rate must be greater than zero.';
    }
    settlementConfig = {
      recipient: values.recipient,
      nightPerCurrencyUnit: values.nightPerCurrencyUnit,
      ...(values.displayName === '' ? {} : { displayName: values.displayName }),
    };
  } else {
    if (values.payeeAddress === '') {
      fieldErrors['payeeAddress'] = 'The payee wallet address is required.';
    }
    settlementConfig = { payeeAddress: values.payeeAddress };
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }
  return {
    ok: true,
    body: {
      provider: values.provider,
      externalAccountRef: values.externalAccountRef,
      ...(apiKey === '' ? {} : { apiKey }),
      settlementConfig,
    },
  };
}
