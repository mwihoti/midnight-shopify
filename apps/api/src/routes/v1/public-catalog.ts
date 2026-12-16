/**
 * Public storefront catalogue and cart quote (M2 design §7.2, §7.4). No session, no cookie, no
 * identity: everything here is readable by an anonymous buyer.
 *
 *   GET  /v1/public/stores/:slug/products                200 { items: PublicProductSummaryDto[], nextCursor }
 *   GET  /v1/public/stores/:slug/products/:productSlug    200 PublicProductDto
 *   POST /v1/public/stores/:slug/cart/quote               200 CartQuoteDto   server-computed totals
 *
 * (`GET /v1/public/stores/:slug` itself is declared by `routes/v1/stores.ts`; see the note at the
 * bottom of this header.)
 *
 * The scope chain is the one §5.2 mandates and it is not optional: `withPublicScope` can see no
 * products at all (it sets no `app.current_store_id`, so RLS shows it zero rows and a catalogue
 * written against it would silently return `[]`), while a merchant `withStoreScope` would see every
 * draft product AND every `product_assets.object_key`. So each handler resolves the slug under
 * `withPublicScope` with `storesRepository.findPublishedBySlug`, then opens
 * `withPublicStoreScope(app.db, store.id, …)`, which marks the transaction
 * `app.scope_kind = 'public_catalog'` and lets the RESTRICTIVE `*_not_public_catalog` policies of
 * migration 0006 remove `product_assets`, `orders`, `entitlements` and the rest from it entirely.
 * `publicCatalogRepository` is the only repository that accepts that scope and it hard-codes
 * `status = 'published'` in every query.
 *
 * `PublicStoreRow` and `PublicProductDetailRow` both carry an `id` - the deliberate server-side
 * bridge to the next scope and to the asset projection - and neither id is declared in any response
 * schema here, so neither can be serialised (an existing integration test asserts the published
 * store body contains no store id; this module keeps that true for products too).
 *
 * Unknown, draft and archived are one answer: `storeNotFound()` for a store, `productNotFound()`
 * for a product, with no detail that distinguishes "never existed" from "not published". The two
 * messages differ from each other only because a *published* store's existence is public by
 * definition - the store route already discloses it - so the product 404 reveals nothing new.
 *
 * `GET /v1/public/stores/:slug` is NOT declared here even though §7.2 extends it with a first page of
 * products: fastify refuses a duplicate method+path at boot and that route already exists in
 * `routes/v1/stores.ts`, so the extension lives there and uses the same `publicCatalogRepository`
 * call and the same pagination shape. This module owns the two product routes and the quote.
 */
import {
  type DbHandle,
  publicCatalogRepository,
  type PublicProductRow,
  type PublicStoreRow,
  storesRepository,
  withPublicScope,
  withPublicStoreScope,
} from '@veilcommerce/db';
import { type CartLineInput, computeCartTotal } from '@veilcommerce/commerce';
import { AppError, cartQuoteBodySchema, isAppError } from '@veilcommerce/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import {
  cartQuoteDtoSchema,
  publicProductDtoSchema,
  publicProductListSchema,
  toCartQuoteDto,
  toPublicProductDto,
  toPublicProductSummaryDto,
} from '../../lib/dto.js';
import { paginationQueryShape, productNotFound } from './products.js';
import { storeNotFound } from './stores.js';

/**
 * The quote is unauthenticated and re-reads up to `MAX_CART_LINES` products per call, so it is
 * limited per IP below the global 120/min. Per-route limits go in `config`, not `schema`, where
 * fastify silently ignores them (M2 design §7.5).
 */
export const CART_QUOTE_RATE_LIMIT = { max: 30, timeWindow: '1 minute' } as const;

/** Loose on purpose: an invalid or reserved slug can never be a published store, so it is a 404. */
const publicSlugParamsSchema = z.object({ slug: z.string().min(1).max(128) });
const publicProductParamsSchema = publicSlugParamsSchema.extend({
  productSlug: z.string().min(1).max(128),
});

/** Exactly the merchant list's pagination contract; see `paginationQueryShape`. */
const publicListQuerySchema = z.object(paginationQueryShape);

/** Resolve the slug to a PUBLISHED store, or throw the shared 404. Reused by `routes/v1/checkout.ts`
 * and `routes/v1/orders.ts`' buyer-facing order lookup - same rule, same 404. */
export async function resolvePublishedStore(db: DbHandle, slug: string): Promise<PublicStoreRow> {
  const store = await withPublicScope(db, (scope) =>
    storesRepository.findPublishedBySlug(scope, slug),
  );
  if (!store) throw storeNotFound();
  return store;
}

/**
 * Translate a `computeCartTotal` failure into an answer that leaks nothing.
 *
 * `computeCartTotal` raises `TENANT_SCOPE_VIOLATION` (403) for a line belonging to another store.
 * That can only happen here if a row from `listPublishedForCart` were not from the scoped store,
 * which the repository's explicit `store_id` filter, the public store scope and RLS all forbid - but
 * if it ever did, a 403 would tell a buyer that a product they must not know about exists. It
 * becomes the same `404` an unknown slug gets (M2 design §7.4).
 *
 * Every other `AppError` keeps its code (an unpublished line or a currency mismatch is `422`) with
 * `details.productId`, which holds a slug here, renamed so the field name does not imply a row id.
 */
export function cartQuoteFailure(error: unknown): unknown {
  if (!isAppError(error)) return error;
  if (error.code === 'TENANT_SCOPE_VIOLATION') return productNotFound();
  const details = error.details;
  if (details === undefined || typeof details.productId !== 'string') return error;
  const { productId, ...rest } = details;
  return new AppError(error.code, error.message, {
    details: { ...rest, productSlug: productId },
  });
}

export const publicCatalogRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/public/stores/:slug/products',
    {
      schema: {
        params: publicSlugParamsSchema,
        querystring: publicListQuerySchema,
        response: { 200: publicProductListSchema },
      },
    },
    async (request) => {
      const store = await resolvePublishedStore(app.db, request.params.slug);
      const { limit, cursor } = request.query;
      const page = await withPublicStoreScope(app.db, store.id, (scope) =>
        publicCatalogRepository.listPublishedProducts(scope, { limit, cursor }),
      );
      return {
        items: page.items.map(toPublicProductSummaryDto),
        nextCursor: page.nextCursor,
      };
    },
  );

  app.get(
    '/public/stores/:slug/products/:productSlug',
    { schema: { params: publicProductParamsSchema, response: { 200: publicProductDtoSchema } } },
    async (request) => {
      const store = await resolvePublishedStore(app.db, request.params.slug);
      const found = await withPublicStoreScope(app.db, store.id, async (scope) => {
        const product = await publicCatalogRepository.getPublishedProductBySlug(
          scope,
          request.params.productSlug,
        );
        if (!product) return null;
        // The bridge id goes to the SECURITY DEFINER projection and nowhere else: this is the only
        // buyer-visible read of `product_assets`, and it returns three display columns - no object
        // key, no hash (M2 design §5.2.1).
        const assets = await publicCatalogRepository.listPublishedAssetMetadata(scope, product.id);
        return { product, assets };
      });
      if (!found) throw productNotFound();
      return toPublicProductDto(found.product, found.assets);
    },
  );

  app.post(
    '/public/stores/:slug/cart/quote',
    {
      config: { rateLimit: CART_QUOTE_RATE_LIMIT },
      schema: {
        params: publicSlugParamsSchema,
        body: cartQuoteBodySchema,
        response: { 200: cartQuoteDtoSchema },
      },
    },
    async (request) => {
      const body = request.body;
      // A cart holds exactly one store (plan §4). Quoting the path's store for a cookie that names
      // another one would silently reprice someone else's cart.
      if (body.storeSlug !== request.params.slug) {
        throw new AppError('VALIDATION_FAILED', 'the cart belongs to a different store', {
          details: {
            issues: [{ path: '/storeSlug', message: 'the cart belongs to a different store' }],
          },
        });
      }
      const store = await resolvePublishedStore(app.db, request.params.slug);
      const rows = await withPublicStoreScope(app.db, store.id, (scope) =>
        publicCatalogRepository.listPublishedForCart(
          scope,
          body.lines.map((line) => line.productSlug),
        ),
      );
      const bySlug = new Map<string, PublicProductRow>(rows.map((row) => [row.slug, row]));

      // Nothing in the cookie is trusted: the price, the title and the currency all come from the
      // row read back here. A slug that did not come back is unknown, draft or archived - one
      // indistinguishable 404, never a line priced from the client's own numbers.
      const lines: CartLineInput[] = body.lines.map((line) => {
        const row = bySlug.get(line.productSlug);
        if (!row) throw productNotFound();
        return {
          // The public catalogue exposes no ids, so the slug is the line identity; see
          // `toCartQuoteDto`.
          productId: row.slug,
          storeId: store.id,
          unitPriceMinor: row.priceMinor,
          currency: row.currency,
          quantity: line.quantity,
          // `listPublishedForCart` hard-codes `status = 'published'` in SQL, so a row that came
          // back IS published; the flag keeps `computeCartTotal`'s own check honest.
          published: true,
        };
      });

      try {
        const total = computeCartTotal(store.id, store.currency, lines);
        return toCartQuoteDto(store.slug, total, new Map(rows.map((row) => [row.slug, row.title])));
      } catch (error) {
        throw cartQuoteFailure(error);
      }
    },
  );
};
