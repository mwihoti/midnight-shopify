/**
 * Store route helpers (M1 design §5.2): merchant paths, the public storefront URL, URL parameter
 * validation for the dynamic segments and the one-shot query flags the settings page renders as
 * banners (`?created=1`, `?saved=1`, `?error=<code>`), so a redirect after a server action can
 * report its outcome without any client state. Pure; unit tested in `routes.test.ts`.
 *
 * Parameter rule: an id that is not a UUID or a slug that cannot be a store slug is `notFound()`
 * in the page before any API call. The API would answer 404 anyway; this only keeps malformed
 * input out of the logs and skips a database round trip.
 */
import { SLUG_MAX_LENGTH, SLUG_MIN_LENGTH, SLUG_PATTERN, uuidSchema } from '@veilcommerce/shared';

import { storePath } from '../site';

export const DASHBOARD_PATH = '/dashboard';
export const NEW_STORE_PATH = '/dashboard/stores/new';

export type SettingsErrorCode = 'forbidden' | 'not_found' | 'conflict' | 'failed';

export interface SettingsFlags {
  created?: boolean | undefined;
  saved?: boolean | undefined;
  error?: SettingsErrorCode | undefined;
}

/** Every flag resolved, as the settings page consumes them. */
export interface ParsedSettingsFlags {
  created: boolean;
  saved: boolean;
  error: SettingsErrorCode | undefined;
}

const SETTINGS_ERROR_CODES: ReadonlySet<string> = new Set<SettingsErrorCode>([
  'forbidden',
  'not_found',
  'conflict',
  'failed',
]);

/** Human text for `?error=<code>` after a status action failed (shown in an Alert). */
export const SETTINGS_ERROR_MESSAGES: Readonly<Record<SettingsErrorCode, string>> = {
  forbidden: 'You do not have permission to change this store. Only owners and admins can.',
  not_found: 'This store is no longer visible to you.',
  conflict: 'The store is in a state that does not allow that change. Reload and try again.',
  failed: 'The change could not be saved. Try again shortly.',
};

/** `/dashboard/<id>/settings` with optional one-shot flags. */
export function storeSettingsPath(storeId: string, flags: SettingsFlags = {}): string {
  const query = new URLSearchParams();
  if (flags.created) query.set('created', '1');
  if (flags.saved) query.set('saved', '1');
  if (flags.error !== undefined) query.set('error', flags.error);
  const encoded = query.toString();
  return `${DASHBOARD_PATH}/${encodeURIComponent(storeId)}/settings${encoded === '' ? '' : `?${encoded}`}`;
}

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Read the settings banners from `searchParams`; unknown error codes are ignored. */
export function parseSettingsFlags(searchParams: SearchParams): ParsedSettingsFlags {
  const error = first(searchParams['error']);
  return {
    created: first(searchParams['created']) === '1',
    saved: first(searchParams['saved']) === '1',
    error:
      error !== undefined && SETTINGS_ERROR_CODES.has(error)
        ? (error as SettingsErrorCode)
        : undefined,
  };
}

/** Map an API failure of a status action to the flag the redirect carries. */
export function settingsErrorForStatus(status: number): SettingsErrorCode {
  switch (status) {
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    default:
      return 'failed';
  }
}

/** The `[storeId]` segment as a lowercase UUID, or `undefined` when it cannot be a store id. */
export function parseStoreIdParam(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const parsed = uuidSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The `[slug]` segment when it has the shape of a store slug (lowercase letters, digits, single
 * hyphens, 3..63 chars; no trimming or lowercasing, the public URL must match exactly). Reserved
 * words pass here: they can never be a published store, so the API's 404 covers them.
 */
export function parsePublicSlugParam(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value.length < SLUG_MIN_LENGTH || value.length > SLUG_MAX_LENGTH) return undefined;
  return SLUG_PATTERN.test(value) ? value : undefined;
}

/** `https://app.example/s/<slug>`: the canonical storefront URL (design §5.2). */
export function publicStoreUrl(appBaseUrl: string, slug: string): string {
  return `${appBaseUrl.replace(/\/+$/, '')}${storePath(slug)}`;
}
