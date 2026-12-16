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
