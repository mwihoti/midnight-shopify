/**
 * FormData -> API body mapping for the product forms (M2 design §8.1). Pure and unit tested; the
 * server actions under `app/dashboard/[storeId]/products/**` call these before validating with the
 * shared zod schemas (`createProductBodySchema`, `updateProductBodySchema`), so the rules below are
 * about what an HTML form can express, not about what is valid:
 *
 * - the price is typed as a decimal and converted to minor units here (`lib/products/price.ts`),
 *   because `minorUnitsSchema` rejects `'5.00'` rather than rounding it;
 * - `''` clears the description — `products.description` is NOT NULL with a `''` default, so there
 *   is no `null` to send;
 * - the slug is sent only while the product has never been published (`canEditProductSlug`; the API
 *   refuses it otherwise with 409 INVALID_STATE_TRANSITION), so a read-only slug field can never
 *   produce that error;
 * - field errors key on the FORM field name, so the API's `priceMinor` is rewritten to `price`
 *   exactly as the store settings action rewrites `themeJson` to `accentColor`.
 */
import {
  type CreateProductBodyInput,
  type UpdateProductBodyInput,
  productSlugSchema,
  slugify,
} from '@veilcommerce/shared';

import { type FieldErrors, formString } from '../forms';

import { PRICE_FIELD, toPriceMinor } from './price';

/** Shown when the API rejects `priceMinor` without a message a merchant could act on. */
const PRICE_INVALID_FALLBACK = 'Enter a price in whole minor units, for example 9.99.';

/** Type alias (not an interface) so it satisfies `FormState.values: Record<string, string>`. */
export type ProductFormValues = {
  title: string;
  slug: string;
  description: string;
  /** Raw decimal text as typed; converted by `toCreateProductBody` / `toUpdateProductBody`. */
  price: string;
};

export function readProductForm(formData: FormData): ProductFormValues {
  return {
    title: formString(formData, 'title'),
    slug: formString(formData, 'slug'),
    description: formString(formData, 'description'),
    price: formString(formData, 'price'),
  };
}

/**
 * Slug suggested from the title, or `''` when it cannot be a product slug.
 *
 * `slugify` can return fewer than three characters (`SLUG_MIN_LENGTH`), and it returns `''` for a
 * title with no slug-able characters at all, so the create form must handle an invalid suggestion
 * rather than assume its output parses: the field is left empty and the merchant types one.
 */
export function suggestProductSlug(title: string): string {
  const candidate = slugify(title);
  return productSlugSchema.safeParse(candidate).success ? candidate : '';
}

/**
 * Address lock rule, mirroring `canChangeProductSlug` in `@veilcommerce/db`: the product address
 * can change until the product is published for the first time, and is fixed afterwards so
 * existing links keep working. The lock keys on `publishedAt`, not on `status`: a product that was
 * published and then unpublished reads `draft` but keeps its address (the API answers 409
 * INVALID_STATE_TRANSITION with `{ field: 'slug', reason: 'published_before' }`).
 */
export function canEditProductSlug(product: { publishedAt: string | null }): boolean {
  return product.publishedAt === null;
}

export type CreateProductBodyResult =
  { ok: true; body: CreateProductBodyInput } | { ok: false; fieldErrors: FieldErrors };

/**
 * New-product form -> `createProductBodySchema` input. There is deliberately no `currency` field in
 * the body: the API takes it from the scoped store. It is still needed HERE, because it decides the
 * decimal exponent of the price, and it must come from the store the API returned — never from a
 * hidden form field a browser could rewrite.
 */
export function toCreateProductBody(
  values: ProductFormValues,
  options: { currency: string },
): CreateProductBodyResult {
  const price = toPriceMinor(values.price, options.currency);
  if (!price.ok) return { ok: false, fieldErrors: { [PRICE_FIELD]: price.message } };
  return {
    ok: true,
    body: {
      slug: values.slug.trim(),
      title: values.title,
      description: values.description,
      priceMinor: price.priceMinor,
    },
  };
}

export type UpdateProductBodyResult =
  { ok: true; body: UpdateProductBodyInput } | { ok: false; fieldErrors: FieldErrors };

/**
 * Edit form -> `updateProductBodySchema` input. `status` is never part of this body: a lifecycle
 * move goes through its own button action, where the API's publish precondition lives.
 */
export function toUpdateProductBody(
  values: ProductFormValues,
  options: { currency: string; slugEditable: boolean },
): UpdateProductBodyResult {
  const price = toPriceMinor(values.price, options.currency);
  if (!price.ok) return { ok: false, fieldErrors: { [PRICE_FIELD]: price.message } };
  const slug = values.slug.trim();
  return {
    ok: true,
    body: {
      title: values.title,
      description: values.description,
      priceMinor: price.priceMinor,
      ...(options.slugEditable && slug !== '' ? { slug } : {}),
    },
  };
}

/**
 * API token -> form field name. The API validates `priceMinor`; the form has a `price` input, and a
 * field error keyed on a name no input carries renders nowhere. Mutates and returns the map, the
 * way the store settings action does for `themeJson`.
 */
export function remapProductFieldErrors(fieldErrors: FieldErrors): FieldErrors {
  if ('priceMinor' in fieldErrors) {
    fieldErrors[PRICE_FIELD] ??= fieldErrors['priceMinor'] ?? PRICE_INVALID_FALLBACK;
    delete fieldErrors['priceMinor'];
  }
  return fieldErrors;
}
