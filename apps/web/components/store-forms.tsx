'use client';

import {
  type StoreDto,
  SLUG_MAX_LENGTH,
  SLUG_MIN_LENGTH,
  STORE_DESCRIPTION_MAX_LENGTH,
  STORE_NAME_MAX_LENGTH,
  slugify,
} from '@veilcommerce/shared';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  FormField,
  Input,
  Select,
  Textarea,
} from '@veilcommerce/ui';
import { type ChangeEvent, useActionState, useId, useState } from 'react';

import { updateAction } from '@/app/dashboard/[storeId]/settings/actions';
import { createStoreAction } from '@/app/dashboard/stores/new/actions';
import { INITIAL_FORM_STATE, type FormState } from '@/lib/forms';
import { DEFAULT_STORE_CURRENCY, STORE_CURRENCIES } from '@/lib/stores/currencies';
import { DEFAULT_ACCENT_COLOR, normalizeAccentColor } from '@/lib/stores/form';

/**
 * Store forms (M1 design §5.2). Client components only so `useActionState` can show field errors
 * and the pending state, and for the two small conveniences that need DOM state: the slug that
 * follows the name until it is edited by hand (`slugify` from `@veilcommerce/shared`, the same
 * function the API would apply) and the colour picker that mirrors the hex text field. Validation
 * and the API calls live in the server actions; plain `<form action>` posts work without
 * JavaScript. No inline scripts (CSP), no client-side API calls.
 */

function FormAlert({ state }: { state: FormState }) {
  if (state.status !== 'error' || !state.message) return null;
  return (
    <Alert variant="destructive" data-testid="form-error">
      <AlertTitle>Check the form</AlertTitle>
      <AlertDescription>{state.message}</AlertDescription>
    </Alert>
  );
}

// ---------------------------------------------------------------------------
// New store
// ---------------------------------------------------------------------------

export function NewStoreForm() {
  const [state, action, pending] = useActionState(createStoreAction, INITIAL_FORM_STATE);
  const [slug, setSlug] = useState(state.values['slug'] ?? '');
  // Once the merchant types into the slug field it stops following the name; clearing it re-arms.
  const [slugTouched, setSlugTouched] = useState((state.values['slug'] ?? '') !== '');

  function onNameChange(event: ChangeEvent<HTMLInputElement>) {
    if (!slugTouched) setSlug(slugify(event.target.value));
  }

  function onSlugChange(event: ChangeEvent<HTMLInputElement>) {
    const next = event.target.value;
    setSlug(next);
    setSlugTouched(next !== '');
  }

  return (
    <form action={action} className="grid gap-5" data-slot="new-store-form">
      <FormAlert state={state} />
      <FormField
        label="Store name"
        htmlFor="store-name"
        description="The headline buyers see on your storefront. You can change it later."
        error={state.fieldErrors['name']}
        required
      >
        <Input
          name="name"
          type="text"
          autoComplete="off"
          required
          maxLength={STORE_NAME_MAX_LENGTH}
          defaultValue={state.values['name'] ?? ''}
          onChange={onNameChange}
        />
      </FormField>
      <FormField
        label="Slug"
        htmlFor="store-slug"
        description={`Your storefront address, /s/your-shop. Lowercase letters, digits and hyphens (${SLUG_MIN_LENGTH}-${SLUG_MAX_LENGTH}). We fill it in from the name; it locks after your first publish.`}
        error={state.fieldErrors['slug']}
        required
      >
        <Input
          name="slug"
          type="text"
          autoComplete="off"
          required
          minLength={SLUG_MIN_LENGTH}
          maxLength={SLUG_MAX_LENGTH}
          spellCheck={false}
          className="font-mono"
          value={slug}
          onChange={onSlugChange}
        />
      </FormField>
      <FormField
        label="Currency"
        htmlFor="store-currency"
        description="What catalogue prices are shown in. Connect your own payment provider later under Payments."
        error={state.fieldErrors['currency']}
        required
      >
        <Select name="currency" defaultValue={state.values['currency'] || DEFAULT_STORE_CURRENCY}>
          {STORE_CURRENCIES.map((currency) => (
            <option key={currency.code} value={currency.code}>
              {currency.code} · {currency.label}
            </option>
          ))}
        </Select>
      </FormField>
      <Button type="submit" loading={pending} className="justify-self-start">
        {pending ? 'Creating store…' : 'Create store'}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface AccentColorFieldProps {
  /** Stored value (`#rrggbb`) or `''` when none. */
  initialValue: string;
  error?: string | undefined;
  disabled?: boolean | undefined;
}

/**
 * Colour picker + hex text field. The text field is the one submitted (`accentColor`); the
 * picker only writes into it, so clearing the text means "no accent colour" (omit), which a bare
 * `<input type="color">` cannot express.
 */
export function AccentColorField({ initialValue, error, disabled }: AccentColorFieldProps) {
  const [text, setText] = useState(initialValue);
  const pickerId = useId();
  const normalised = normalizeAccentColor(text);
  const pickerValue =
    normalised.ok && normalised.value !== undefined ? normalised.value : DEFAULT_ACCENT_COLOR;

  return (
    <FormField
      label="Accent colour"
      htmlFor="store-accentColor"
      description="Hex colour (#rrggbb) used by the storefront. Leave empty for the default."
      error={error}
    >
      {(control) => (
        <div className="flex items-center gap-3">
          <input
            id={pickerId}
            type="color"
            aria-label="Pick an accent colour"
            data-slot="accent-color-picker"
            className="size-10 shrink-0 cursor-pointer rounded-md border border-input bg-background p-1 disabled:cursor-not-allowed disabled:opacity-50"
            value={pickerValue}
            disabled={disabled}
            onChange={(event) => setText(event.target.value)}
          />
          <Input
            {...control}
            name="accentColor"
            type="text"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            placeholder={DEFAULT_ACCENT_COLOR}
            className="max-w-40 font-mono"
            value={text}
            disabled={disabled}
            onChange={(event) => setText(event.target.value)}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled || text === ''}
            onClick={() => setText('')}
          >
            Clear
          </Button>
        </div>
      )}
    </FormField>
  );
}

export interface StoreSettingsFormProps {
  store: StoreDto;
  /** False for the `member` role: the form renders read-only (the API would answer 403). */
  canManage: boolean;
  /** Slug lock rule (`canEditSlug`): editable until the store's first publication. */
  slugEditable: boolean;
}

export function StoreSettingsForm({ store, canManage, slugEditable }: StoreSettingsFormProps) {
  const [state, action, pending] = useActionState(updateAction, INITIAL_FORM_STATE);
  const disabled = !canManage;
  const value = (field: string, fallback: string | null) => state.values[field] ?? fallback ?? '';

  return (
    <form action={action} className="grid gap-5" data-slot="store-settings-form">
      <FormAlert state={state} />
      <input type="hidden" name="storeId" value={store.id} />
      {/* The slug lock keys on the first publication, not on the status (`canEditSlug`); the
          server action re-applies it from this value. `''` means "never published". */}
      <input type="hidden" name="currentPublishedAt" value={store.publishedAt ?? ''} />
      <fieldset disabled={disabled} className="grid gap-5 disabled:opacity-80">
        <FormField label="Store name" htmlFor="store-name" error={state.fieldErrors['name']}>
          <Input
            name="name"
            type="text"
            autoComplete="off"
            required
            maxLength={STORE_NAME_MAX_LENGTH}
            defaultValue={value('name', store.name)}
          />
        </FormField>
        <FormField
          label="Description"
          htmlFor="store-description"
          description={`Shown on the storefront. Up to ${STORE_DESCRIPTION_MAX_LENGTH} characters; leave empty to remove it.`}
          error={state.fieldErrors['description']}
        >
          <Textarea
            name="description"
            maxLength={STORE_DESCRIPTION_MAX_LENGTH}
            rows={4}
            defaultValue={value('description', store.description)}
          />
        </FormField>
        <FormField
          label="Support email"
          htmlFor="store-supportEmail"
          description="Shown to buyers as a mailto link. Leave empty to show no contact."
          error={state.fieldErrors['supportEmail']}
        >
          <Input
            name="supportEmail"
            type="email"
            autoComplete="off"
            defaultValue={value('supportEmail', store.supportEmail)}
          />
        </FormField>
        <AccentColorField
          initialValue={store.themeJson.accentColor ?? ''}
          error={state.fieldErrors['accentColor']}
          disabled={disabled}
        />
        <FormField
          label="Slug"
          htmlFor="store-slug"
          description={
            slugEditable
              ? `The storefront address: /s/<slug>. It can be changed until the store is published for the first time.`
              : `The storefront address is fixed once the store has been published for the first time, so existing links and the canonical URL keep working. Create a new store for a new address.`
          }
          error={state.fieldErrors['slug']}
        >
          <Input
            name="slug"
            type="text"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            minLength={SLUG_MIN_LENGTH}
            maxLength={SLUG_MAX_LENGTH}
            readOnly={!slugEditable}
            aria-readonly={!slugEditable ? true : undefined}
            defaultValue={slugEditable ? value('slug', store.slug) : store.slug}
          />
        </FormField>
        <Button type="submit" loading={pending} disabled={disabled} className="justify-self-start">
          {pending ? 'Saving…' : 'Save settings'}
        </Button>
      </fieldset>
    </form>
  );
}
