/**
 * FormData -> API body mapping for the store forms (M1 design §5.2). Pure and unit tested; the
 * server actions in `app/dashboard/**` call these before validating with the shared zod schemas
 * (`createStoreBodySchema`, `updateStoreBodySchema`), so the rules below are about what an HTML
 * form can express, not about what is valid:
 *
 * - `''` means "clear" for the nullable settings (`description`, `supportEmail` -> `null`) and
 *   "use the default" for `currency` (omitted -> the API's `USD`);
 * - the accent colour is normalised to `#rrggbb` (`#abc` and `abcdef` are accepted and expanded;
 *   `''` omits the token, which clears it because `themeJson` is replaced as a whole);
 * - the slug is sent only while the store has never been published (`canEditSlug`; the API
 *   refuses it otherwise with 409 INVALID_STATE_TRANSITION), so a read-only slug field can never
 *   produce that error.
 */
import {
  type CreateStoreBodyInput,
  HEX_COLOR_PATTERN,
  type UpdateStoreBodyInput,
} from '@veilcommerce/shared';

import { formString } from '../forms';

// ---------------------------------------------------------------------------
// Accent colour
// ---------------------------------------------------------------------------

export const ACCENT_COLOR_ERROR = 'Use a hex colour such as #2563eb.';

/** Shown when no accent colour is stored; also the `<input type="color">` default. */
export const DEFAULT_ACCENT_COLOR = '#2563eb';

export type AccentColorResult =
  { ok: true; value: string | undefined } | { ok: false; message: string };

/**
 * `#2563EB`, `2563eb` and `#25e` all become `#2563eb`; whitespace is ignored; `''` is "no
 * accent colour" (`value: undefined`). Anything else is an error with a human message.
 */
export function normalizeAccentColor(raw: string): AccentColorResult {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: undefined };
  const body = (trimmed.startsWith('#') ? trimmed.slice(1) : trimmed).toLowerCase();
  const expanded =
    body.length === 3 && /^[0-9a-f]{3}$/.test(body)
      ? body
          .split('')
          .map((char) => char + char)
          .join('')
      : body;
  const candidate = `#${expanded}`;
  return HEX_COLOR_PATTERN.test(candidate)
    ? { ok: true, value: candidate }
    : { ok: false, message: ACCENT_COLOR_ERROR };
}

// ---------------------------------------------------------------------------
// New store
// ---------------------------------------------------------------------------

/** Type alias (not an interface) so it satisfies `FormState.values: Record<string, string>`. */
export type CreateStoreFormValues = {
  name: string;
  slug: string;
  currency: string;
};

export function readCreateStoreForm(formData: FormData): CreateStoreFormValues {
  return {
    name: formString(formData, 'name'),
    slug: formString(formData, 'slug'),
    currency: formString(formData, 'currency'),
  };
}

/** Input for `createStoreBodySchema`; an empty currency lets the schema default apply. */
export function toCreateStoreBody(values: CreateStoreFormValues): CreateStoreBodyInput {
  const currency = values.currency.trim();
  return {
    name: values.name,
    slug: values.slug,
    ...(currency === '' ? {} : { currency }),
  };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Type alias (not an interface) so it satisfies `FormState.values: Record<string, string>`. */
export type StoreSettingsFormValues = {
  name: string;
  description: string;
  supportEmail: string;
  /** Raw text as typed; normalised by `toUpdateStoreBody`. */
  accentColor: string;
  slug: string;
};

export function readStoreSettingsForm(formData: FormData): StoreSettingsFormValues {
  return {
    name: formString(formData, 'name'),
    description: formString(formData, 'description'),
    supportEmail: formString(formData, 'supportEmail'),
    accentColor: formString(formData, 'accentColor'),
    slug: formString(formData, 'slug'),
  };
}

/**
 * Slug lock rule (design §3.4, §4.2), mirroring `canChangeSlug` in `@veilcommerce/db`: the
 * storefront address can change until the store is published for the first time, and is fixed
 * afterwards so existing links and the canonical URL keep working. The lock therefore keys on
 * `publishedAt`, not on `status`: a store that was published and then unpublished reads `draft`
 * but keeps its address (the API answers 409 INVALID_STATE_TRANSITION with
 * `{ field: 'slug', reason: 'published_before' }`).
 */
export function canEditSlug(store: { publishedAt: string | null }): boolean {
  return store.publishedAt === null;
}

export type UpdateStoreBodyResult =
  { ok: true; body: UpdateStoreBodyInput } | { ok: false; fieldErrors: Record<string, string> };

/**
 * Settings form -> `updateStoreBodySchema` input. `''` clears `description` / `supportEmail`
 * (`null`); the accent colour is normalised (an invalid one is a field error on `accentColor`,
 * the form's field name, not the API's `themeJson`); `slug` is included only when the store has
 * never been published (`slugEditable`, from `canEditSlug`) and the field is non-empty.
 */
export function toUpdateStoreBody(
  values: StoreSettingsFormValues,
  options: { slugEditable: boolean },
): UpdateStoreBodyResult {
  const accent = normalizeAccentColor(values.accentColor);
  if (!accent.ok) return { ok: false, fieldErrors: { accentColor: accent.message } };

  const description = values.description.trim();
  const supportEmail = values.supportEmail.trim();
  const slug = values.slug.trim();

  return {
    ok: true,
    body: {
      name: values.name,
      description: description === '' ? null : values.description,
      supportEmail: supportEmail === '' ? null : values.supportEmail,
      themeJson: accent.value === undefined ? {} : { accentColor: accent.value },
      ...(options.slugEditable && slug !== '' ? { slug } : {}),
    },
  };
}
