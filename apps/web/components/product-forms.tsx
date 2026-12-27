'use client';

import {
  type ProductDto,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
  PRODUCT_TITLE_MAX_LENGTH,
  SLUG_MAX_LENGTH,
  SLUG_MIN_LENGTH,
} from '@veilcommerce/shared';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  FormField,
  Input,
  Textarea,
} from '@veilcommerce/ui';
import { type ChangeEvent, useActionState, useState } from 'react';

import { updateProductAction } from '@/app/dashboard/[storeId]/products/[productId]/actions';
import { createProductAction } from '@/app/dashboard/[storeId]/products/new/actions';
import { INITIAL_FORM_STATE, type FormState } from '@/lib/forms';
import { suggestProductSlug } from '@/lib/products/form';
import { priceExponent, priceInputValue } from '@/lib/products/price';

/**
 * Product forms (M2 design §8.1). Client components only so `useActionState` can show field errors
 * and the pending state, and for the one convenience that needs DOM state: the slug that follows
 * the title until it is edited by hand. `suggestProductSlug` returns `''` when `slugify` produced
 * something shorter than the 3-character minimum, so the field is simply left for the merchant to
 * fill rather than pre-filled with a value the API would refuse.
 *
 * Validation and the API calls live in the server actions; plain `<form action>` posts work without
 * JavaScript. No inline scripts (CSP), and the file upload is a separate island
 * (`components/asset-upload.tsx`) because `formString` cannot read a `File`.
 *
 * `htmlFor` is `product-<field>` so it is unique per page (the store forms use `store-<field>`),
 * and the label strings are part of the Playwright contract (`getByLabel`).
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

/** "9.99" for a two-decimal currency, "500" for a zero-decimal one. */
function priceHint(currency: string): string {
  const exponent = priceExponent(currency);
  return exponent === 0
    ? `Whole ${currency} — this currency has no decimals, for example 500.`
    : `Amount in ${currency}, with at most ${exponent} decimals, for example 9.99. Use 0 for a free product.`;
}

const SLUG_DESCRIPTION = `The product address inside the storefront: /s/<store>/products/<slug>. Lowercase letters, digits and single hyphens, ${SLUG_MIN_LENGTH}–${SLUG_MAX_LENGTH} characters. Fixed once the product is published for the first time.`;

// ---------------------------------------------------------------------------
// New product
// ---------------------------------------------------------------------------

export interface NewProductFormProps {
  storeId: string;
  /** The store's currency, from the API — it decides the number of decimals the price may carry. */
  currency: string;
}

export function NewProductForm({ storeId, currency }: NewProductFormProps) {
  const [state, action, pending] = useActionState(createProductAction, INITIAL_FORM_STATE);
  const [slug, setSlug] = useState(state.values['slug'] ?? '');
  // Once the merchant types into the slug field it stops following the title; clearing it re-arms.
  const [slugTouched, setSlugTouched] = useState((state.values['slug'] ?? '') !== '');

  function onTitleChange(event: ChangeEvent<HTMLInputElement>) {
    if (!slugTouched) setSlug(suggestProductSlug(event.target.value));
  }

  function onSlugChange(event: ChangeEvent<HTMLInputElement>) {
    const next = event.target.value;
    setSlug(next);
    setSlugTouched(next !== '');
  }

  return (
    <form action={action} className="grid gap-5" data-slot="new-product-form">
      <FormAlert state={state} />
      <input type="hidden" name="storeId" value={storeId} />
      <FormField
        label="Product title"
        htmlFor="product-title"
        description="What buyers see on the product card and page. You can edit it any time."
        error={state.fieldErrors['title']}
        required
      >
        <Input
          name="title"
          type="text"
          autoComplete="off"
          required
          maxLength={PRODUCT_TITLE_MAX_LENGTH}
          defaultValue={state.values['title'] ?? ''}
          onChange={onTitleChange}
        />
      </FormField>
      <FormField
        label="Slug"
        htmlFor="product-slug"
        description={`The tail of the product address: /products/${'${slug}'}. ${SLUG_DESCRIPTION} We fill it in from the title until you edit it.`}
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
        label="Price"
        htmlFor="product-price"
        description={priceHint(currency)}
        error={state.fieldErrors['price']}
        required
      >
        <Input
          name="price"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          required
          className="max-w-40 font-mono"
          defaultValue={state.values['price'] ?? ''}
        />
      </FormField>
      <FormField
        label="Description"
        htmlFor="product-description"
        description={`A short blurb for the product page. Up to ${PRODUCT_DESCRIPTION_MAX_LENGTH} characters; leave blank to skip.`}
        error={state.fieldErrors['description']}
      >
        <Textarea
          name="description"
          maxLength={PRODUCT_DESCRIPTION_MAX_LENGTH}
          rows={4}
          defaultValue={state.values['description'] ?? ''}
        />
      </FormField>
      <Button type="submit" loading={pending} className="justify-self-start">
        {pending ? 'Creating product…' : 'Create product'}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------

export interface ProductSettingsFormProps {
  storeId: string;
  product: ProductDto;
  /** False for the `member` role: the form renders read-only (the API would answer 403). */
  canManage: boolean;
  /** Address lock rule (`canEditProductSlug`): editable until the first publication. */
  slugEditable: boolean;
}

export function ProductSettingsForm({
  storeId,
  product,
  canManage,
  slugEditable,
}: ProductSettingsFormProps) {
  const [state, action, pending] = useActionState(updateProductAction, INITIAL_FORM_STATE);
  const disabled = !canManage;
  const value = (field: string, fallback: string) => state.values[field] ?? fallback;

  return (
    <form action={action} className="grid gap-5" data-slot="product-settings-form">
      <FormAlert state={state} />
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="productId" value={product.id} />
      <fieldset disabled={disabled} className="grid gap-5 disabled:opacity-80">
        <FormField
          label="Product title"
          htmlFor="product-title"
          error={state.fieldErrors['title']}
          required
        >
          <Input
            name="title"
            type="text"
            autoComplete="off"
            required
            maxLength={PRODUCT_TITLE_MAX_LENGTH}
            defaultValue={value('title', product.title)}
          />
        </FormField>
        <FormField
          label="Price"
          htmlFor="product-price"
          description={priceHint(product.currency)}
          error={state.fieldErrors['price']}
          required
        >
          <Input
            name="price"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            required
            className="max-w-40 font-mono"
            defaultValue={value('price', priceInputValue(product.priceMinor, product.currency))}
          />
        </FormField>
        <FormField
          label="Description"
          htmlFor="product-description"
          description={`A short blurb for the product page. Up to ${PRODUCT_DESCRIPTION_MAX_LENGTH} characters; clear it to remove it.`}
          error={state.fieldErrors['description']}
        >
          <Textarea
            name="description"
            maxLength={PRODUCT_DESCRIPTION_MAX_LENGTH}
            rows={4}
            defaultValue={value('description', product.description)}
          />
        </FormField>
        <FormField
          label="Slug"
          htmlFor="product-slug"
          description={
            slugEditable
              ? SLUG_DESCRIPTION
              : 'The product address is fixed once the product has been published for the first time, so existing links keep working. Create a new product for a new address.'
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
            defaultValue={slugEditable ? value('slug', product.slug) : product.slug}
          />
        </FormField>
        <Button type="submit" loading={pending} disabled={disabled} className="justify-self-start">
          {pending ? 'Saving…' : 'Save product'}
        </Button>
      </fieldset>
    </form>
  );
}
