'use client';

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  FormField,
  Input,
  Select,
} from '@veilcommerce/ui';
import { useActionState, useState } from 'react';

import { createPaymentAccountAction } from '@/app/dashboard/[storeId]/payments/actions';
import { INITIAL_FORM_STATE, type FormState } from '@/lib/forms';
import {
  MERCHANT_PROVIDER_IDS,
  PROVIDER_LABELS,
  isMerchantProviderId,
  type MerchantProviderId,
} from '@/lib/payments/form';

/**
 * Create-payment-account form (M3 API, UI closed in M6). A client component so `useActionState`
 * can show field errors and the pending state, and so the provider select can swap the
 * provider-specific settlement fields (the one convenience that needs DOM state). Validation and
 * the API call live in the server action; a plain `<form action>` post still works without
 * JavaScript for the initially rendered provider (switching providers is the part that needs JS).
 * No inline scripts (CSP), no client-side API calls. The API key field is never re-filled after a
 * failed submit (`lib/forms.ts`'s secrets rule).
 */

function FormAlert({ state }: { state: FormState }) {
  if (state.status !== 'error' || !state.message) return null;
  return (
    <Alert variant="destructive" data-testid="form-error">
      <AlertTitle>Could not save</AlertTitle>
      <AlertDescription>{state.message}</AlertDescription>
    </Alert>
  );
}

const REF_DESCRIPTIONS: Readonly<Record<MerchantProviderId, string>> = {
  hushh: 'Your registered .night name (the registry entry checkout pays to).',
  'request-network': 'Your Request Network client id.',
  'onchain-watcher': 'A label for this wallet at the provider side, e.g. the exchange account id.',
};

export function CreatePaymentAccountForm({ storeId }: { storeId: string }) {
  const [state, action, pending] = useActionState(createPaymentAccountAction, INITIAL_FORM_STATE);
  const initialProvider = state.values['provider'];
  const [provider, setProvider] = useState<MerchantProviderId>(
    initialProvider !== undefined && isMerchantProviderId(initialProvider)
      ? initialProvider
      : 'onchain-watcher',
  );
  const value = (field: string) => state.values[field] ?? '';

  return (
    <form action={action} className="grid gap-5" data-slot="new-payment-account-form">
      <FormAlert state={state} />
      <input type="hidden" name="storeId" value={storeId} />
      <FormField
        label="Provider"
        htmlFor="payment-provider"
        description="A store can hold one active account per provider. New accounts start as pending."
        error={state.fieldErrors['provider']}
      >
        <Select
          name="provider"
          value={provider}
          onChange={(event) => {
            const next = event.target.value;
            if (isMerchantProviderId(next)) setProvider(next);
          }}
        >
          {MERCHANT_PROVIDER_IDS.map((id) => (
            <option key={id} value={id}>
              {PROVIDER_LABELS[id]}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField
        label="Provider account reference"
        htmlFor="payment-externalAccountRef"
        description={REF_DESCRIPTIONS[provider]}
        error={state.fieldErrors['externalAccountRef']}
      >
        <Input
          name="externalAccountRef"
          type="text"
          autoComplete="off"
          spellCheck={false}
          required
          maxLength={256}
          className="font-mono"
          defaultValue={value('externalAccountRef')}
        />
      </FormField>

      {provider === 'hushh' ? (
        <>
          <FormField
            label="Recipient"
            htmlFor="payment-recipient"
            description="The .night name or address shielded NIGHT settles to. Your wallet, never the platform's."
            error={state.fieldErrors['recipient']}
          >
            <Input
              name="recipient"
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={256}
              className="font-mono"
              defaultValue={value('recipient')}
            />
          </FormField>
          <FormField
            label="NIGHT per currency unit"
            htmlFor="payment-nightPerCurrencyUnit"
            description="Conversion rate at checkout: how many NIGHT one unit of the store currency costs, as a plain decimal (e.g. 2 or 0.5)."
            error={state.fieldErrors['nightPerCurrencyUnit']}
          >
            <Input
              name="nightPerCurrencyUnit"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              maxLength={32}
              className="max-w-40 font-mono"
              defaultValue={value('nightPerCurrencyUnit')}
            />
          </FormField>
          <FormField
            label="Display name (optional)"
            htmlFor="payment-displayName"
            description="Shown to the buyer in the Hushh payment panel instead of the raw recipient."
            error={state.fieldErrors['displayName']}
          >
            <Input
              name="displayName"
              type="text"
              autoComplete="off"
              maxLength={256}
              defaultValue={value('displayName')}
            />
          </FormField>
        </>
      ) : (
        <FormField
          label="Payee wallet address"
          htmlFor="payment-payeeAddress"
          description="Invoices settle directly to this merchant-owned address; the platform never holds funds."
          error={state.fieldErrors['payeeAddress']}
        >
          <Input
            name="payeeAddress"
            type="text"
            autoComplete="off"
            spellCheck={false}
            maxLength={128}
            className="font-mono"
            defaultValue={value('payeeAddress')}
          />
        </FormField>
      )}

      <FormField
        label="Provider API key (optional)"
        htmlFor="payment-apiKey"
        description="Sealed server-side the moment it arrives and never shown again. Request Network needs one; Hushh and the on-chain watcher do not. Leave empty to store none."
        error={state.fieldErrors['apiKey']}
      >
        <Input
          name="apiKey"
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={4096}
          defaultValue=""
        />
      </FormField>

      <Button type="submit" disabled={pending} className="justify-self-start">
        {pending ? 'Adding account…' : 'Add payment account'}
      </Button>
    </form>
  );
}
