/**
 * Payment-accounts route helpers (M3 API, M6 UI): the merchant path and the one-shot query flags
 * its redirects carry (`?created=1`, `?saved=1`, `?error=<code>`), mirroring `lib/stores/routes.ts`
 * so the page reports server-action outcomes without client state. Pure; unit tested in
 * `routes.test.ts`.
 */
import { DASHBOARD_PATH } from '../stores/routes';

export type PaymentsErrorCode = 'forbidden' | 'not_found' | 'conflict' | 'failed';

export interface PaymentsFlags {
  created?: boolean | undefined;
  saved?: boolean | undefined;
  error?: PaymentsErrorCode | undefined;
}

export interface ParsedPaymentsFlags {
  created: boolean;
  saved: boolean;
  error: PaymentsErrorCode | undefined;
}

const PAYMENTS_ERROR_CODES: ReadonlySet<string> = new Set<PaymentsErrorCode>([
  'forbidden',
  'not_found',
  'conflict',
  'failed',
]);

/** Human text for `?error=<code>` after a status action failed (shown in an Alert). */
export const PAYMENTS_ERROR_MESSAGES: Readonly<Record<PaymentsErrorCode, string>> = {
  forbidden: 'You do not have permission to manage payment accounts. Only owners and admins can.',
  not_found: 'This payment account is no longer visible to you.',
  conflict:
    'Another account for this provider is already active. A store can have one active account per provider; disable the other one first.',
  failed: 'The change could not be saved. Try again shortly.',
};

/** `/dashboard/<id>/payments` with optional one-shot flags. */
export function paymentAccountsPath(storeId: string, flags: PaymentsFlags = {}): string {
  const query = new URLSearchParams();
  if (flags.created) query.set('created', '1');
  if (flags.saved) query.set('saved', '1');
  if (flags.error !== undefined) query.set('error', flags.error);
  const encoded = query.toString();
  return `${DASHBOARD_PATH}/${encodeURIComponent(storeId)}/payments${encoded === '' ? '' : `?${encoded}`}`;
}

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Read the payments banners from `searchParams`; unknown error codes are ignored. */
export function parsePaymentsFlags(searchParams: SearchParams): ParsedPaymentsFlags {
  const error = first(searchParams['error']);
  return {
    created: first(searchParams['created']) === '1',
    saved: first(searchParams['saved']) === '1',
    error:
      error !== undefined && PAYMENTS_ERROR_CODES.has(error)
        ? (error as PaymentsErrorCode)
        : undefined,
  };
}

/** Map an API failure of a status action to the flag the redirect carries. */
export function paymentsErrorForStatus(status: number): PaymentsErrorCode {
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
