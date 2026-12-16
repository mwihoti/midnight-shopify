/**
 * Merchant order list route helpers (M3 design, docs/M3_DESIGN.md), mirroring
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

