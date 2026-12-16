/**
 * Merchant order route helpers (M3 design, docs/M3_DESIGN.md section 6; the detail-page helpers
 * and the exception/refund action flags are M4, docs/M4_DESIGN.md §6/§8), mirroring
 * `lib/products/routes.ts`. Pure; unit tested in `routes.test.ts`.
 */
import { type MerchantOrderDto, uuidSchema } from '@veilcommerce/shared';

/**
 * `GET /v1/stores/:id/orders` response shape. `@veilcommerce/shared` exports `MerchantOrderDto`
 * but, unlike `ProductListDto`, has no named type for its list wrapper (`merchantOrderListSchema`
 * lives only in `apps/api/src/lib/dto.ts`); declared here rather than added to the shared package,
 * which this task does not touch.
 */
export interface MerchantOrderListDto {
  items: MerchantOrderDto[];
  nextCursor: string | null;
}

/** Rows fetched per page of the merchant order list. The API clamps `?limit` to 100. */
export const ORDER_LIST_PAGE_LIMIT = 20;

/** Longest `?cursor` the API accepts (`paginationQueryShape` in `apps/api`). */
export const ORDER_CURSOR_MAX_LENGTH = 256;

export interface OrderListFlags {
  /** Keyset cursor for the next page of the list (`{ items, nextCursor }`). */
  cursor?: string | undefined;
}

export interface ParsedOrderListFlags {
  cursor: string | undefined;
}

/** `/dashboard/<storeId>/orders` with an optional pagination cursor. */
export function merchantOrdersPath(storeId: string, flags: OrderListFlags = {}): string {
  const query = new URLSearchParams();
  if (flags.cursor !== undefined && flags.cursor !== '') query.set('cursor', flags.cursor);
  const encoded = query.toString();
  return `/dashboard/${encodeURIComponent(storeId)}/orders${encoded === '' ? '' : `?${encoded}`}`;
}

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Read the pagination cursor from `searchParams`; an overlong or empty value is dropped. */
export function parseOrderListFlags(searchParams: SearchParams): ParsedOrderListFlags {
  const cursor = first(searchParams['cursor'])?.trim();
  return {
    cursor:
      cursor === undefined || cursor === '' || cursor.length > ORDER_CURSOR_MAX_LENGTH
        ? undefined
        : cursor,
  };
}

/** The `[orderId]` segment as a lowercase UUID, or `undefined` when it cannot be an order id. */
export function parseOrderIdParam(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const parsed = uuidSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

// ---------------------------------------------------------------------------
// Order detail page (M4 design §8): exception resolution and refund actions.
// ---------------------------------------------------------------------------

export type OrderDetailErrorCode =
  'forbidden' | 'not_found' | 'conflict' | 'invalid_amount' | 'failed';

export interface OrderDetailFlags {
  saved?: boolean | undefined;
  error?: OrderDetailErrorCode | undefined;
}

/** Every flag resolved, as the order detail page consumes them. */
export interface ParsedOrderDetailFlags {
  saved: boolean;
  error: OrderDetailErrorCode | undefined;
}

const ORDER_DETAIL_ERROR_CODES: ReadonlySet<string> = new Set<OrderDetailErrorCode>([
  'forbidden',
  'not_found',
  'conflict',
  'invalid_amount',
  'failed',
]);

/** Human text for `?error=<code>` after an exception/refund action failed (shown in an Alert). */
export const ORDER_DETAIL_ERROR_MESSAGES: Readonly<Record<OrderDetailErrorCode, string>> = {
  forbidden:
    'Only an owner or admin (manager) of the organisation can do that. Your role is member.',
  not_found: 'This order is no longer visible to you.',
  conflict:
    'This order is no longer in a state that allows that action. Reload the page and try again.',
  invalid_amount:
    'Enter the settled amount as digits only (no decimal point or currency symbol) — the integer base units you verified were received.',
  failed: 'The change could not be saved. Try again shortly.',
};

/** `/dashboard/<storeId>/orders/<orderId>` with optional one-shot flags. */
export function orderDetailPath(
  storeId: string,
  orderId: string,
  flags: OrderDetailFlags = {},
): string {
  const query = new URLSearchParams();
  if (flags.saved) query.set('saved', '1');
  if (flags.error !== undefined) query.set('error', flags.error);
  const encoded = query.toString();
  const base = `/dashboard/${encodeURIComponent(storeId)}/orders/${encodeURIComponent(orderId)}`;
  return encoded === '' ? base : `${base}?${encoded}`;
}

/** Read the order detail banners from `searchParams`; unknown error codes are ignored. */
export function parseOrderDetailFlags(searchParams: SearchParams): ParsedOrderDetailFlags {
  const error = first(searchParams['error']);
  return {
    saved: first(searchParams['saved']) === '1',
    error:
      error !== undefined && ORDER_DETAIL_ERROR_CODES.has(error)
        ? (error as OrderDetailErrorCode)
        : undefined,
  };
}

/** Map an API failure of an exception/refund action to the flag the redirect carries. */
export function orderDetailErrorForStatus(status: number): OrderDetailErrorCode {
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

/**
 * Integer asset base units, digits only — the same shape the "confirm paid" form asks the
 * merchant to type (and the API's own `assetBaseUnitsSchema` in `apps/api/src/routes/v1/orders.ts`
 * validates server-side regardless). `undefined` for anything else, including a leading/trailing
 * sign, a decimal point, or whitespace that was not trimmed.
 */
export function parseSettledAmountInput(value: string): string | undefined {
  const trimmed = value.trim();
  return /^\d{1,64}$/.test(trimmed) ? trimmed : undefined;
}
