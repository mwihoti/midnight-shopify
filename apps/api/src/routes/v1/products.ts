/**
 * Merchant catalogue routes (M2 design §7.1). The four asset routes of the same table live in
 * `routes/v1/assets.ts`.
 *
 *   GET   /v1/stores/:id/products              200 { items: ProductDto[], nextCursor }  ?status&limit&cursor
 *   POST  /v1/stores/:id/products              201 ProductDto     draft; currency from the store
 *   GET   /v1/stores/:id/products/:productId   200 ProductDto     404 when not visible
 *   PATCH /v1/stores/:id/products/:productId   200 ProductDto     fields, slug (never published), status
 *
 * Three rules this module exists to enforce:
 *
 * 1. **Authentication is not a hook.** `request.user` is merely populated by `registerSession`, so
 *    every handler below starts with `const { id: userId } = requireUser(request);`. A handler that
 *    forgets it is silently public.
 * 2. **The store id in the path is a selector, never authority.** It is re-resolved with
 *    `storesRepository.getForUser` under the caller's own scope, and only the returned `store.id`
 *    reaches `withStoreScope`. A store the caller cannot see answers the byte-identical `404` of a
 *    missing one (`storeNotFound`), so membership is not probeable; `403 FORBIDDEN` with
 *    `details: { reason: 'manager_role_required', role }` is only for a caller who CAN see the row
 *    and lacks the role - exactly the split `storesRepository.update` already makes.
 * 3. **Status never moves through `update`.** A status change goes through
 *    `productsRepository.transition`, where the "at least one verified asset" publish precondition
 *    lives. A PATCH carrying both fields and a status runs both inside the SAME `withStoreScope`
 *    callback, so a refused transition (409 / 422) rolls the field update back with it.
 *
 * `403 TENANT_SCOPE_VIOLATION`, which `apps/api/routes.md` advertised for store-scope mismatches
 * "M2+", is deliberately NOT used by these four routes. The case §7.1 imagined for it - a
 * `:productId` that resolves under a different store than the path's - cannot arise without
 * contradicting rule 2: `productsRepository.getById` runs inside `withStoreScope(store.id)`, and
 * both the explicit `store_id` filter and RLS return no row, which MUST be a `404`. Answering `403`
 * would mean looking the product up OUTSIDE the path's store, and that lookup is itself the
 * existence leak the 404 rule exists to prevent. The contract is no longer dangling: `assets.ts`
 * uses the code for the one case where it leaks nothing (`assetProductMismatch` - an asset visible
 * to this store scope but hanging off a different product than the path names), and routes.md now
 * documents exactly that. The only other code that raises it is `computeCartTotal`, which
 * `routes/v1/public-catalog.ts` converts back to a `404` for the reason above.
 */
import {
  type DbHandle,
  isManagerRole,
  type ProductRow,
  productsRepository,
  type StoreWithRole,
  storesRepository,
  withStoreScope,
  withUserScope,
} from '@veilcommerce/db';
import {
  AppError,
  createProductBodySchema,
  productStatusSchema,
  updateProductBodySchema,
  uuidSchema,
} from '@veilcommerce/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { productDtoSchema, productListSchema, toProductDto } from '../../lib/dto.js';
import { requireUser } from '../../plugins/session.js';
import { storeNotFound } from './stores.js';

/**
 * Writes are cheaper than an upload intent but still allocate rows and audit events; the global
 * limiter (120/min/IP) stays the ceiling for reads. Per-route limits belong in `config`, NOT in
 * `schema`, where fastify silently ignores them (M2 design §7.5).
 */
export const PRODUCT_WRITE_RATE_LIMIT = { max: 60, timeWindow: '1 minute' } as const;

const storeIdParamsSchema = z.object({ id: uuidSchema });
const productParamsSchema = z.object({ id: uuidSchema, productId: uuidSchema });

/**
 * The M2 pagination parameters, shared with the public catalogue (`routes/v1/public-catalog.ts`) so
 * both lists answer `?limit=` and `?cursor=` identically.
 *
 * The maximum page size is 100 (M2 design §7.1) but an over-large `?limit` is NOT a validation
 * error: the repositories clamp to `PRODUCT_PAGE_LIMIT_MAX` / `PUBLIC_CATALOG_LIMIT_MAX`, so
 * `?limit=5000` returns a full page rather than a 400. An unrecognised `?cursor` IS an error -
 * `decodeProductCursor` throws `VALIDATION_FAILED` with `details.field = 'cursor'`.
 *
 * An EMPTY value means "not supplied": a client that always renders both parameters
 * (`?limit=&cursor=`) is asking for the first page, which is also how the repositories read `''`.
 */
export const paginationQueryShape = {
  limit: z
    .union([z.literal(''), z.coerce.number().int().min(1)])
    .optional()
    .transform((value) => (value === '' ? undefined : value)),
  cursor: z
    .string()
    .trim()
    .max(256)
    .optional()
    .transform((value) => (value === '' ? undefined : value)),
} as const;

const productListQuerySchema = z.object({
  status: productStatusSchema.optional(),
  ...paginationQueryShape,
});

/** Same body for a missing product, another tenant's product and a product RLS hides. */
export function productNotFound(): AppError {
  return new AppError('NOT_FOUND', 'product not found');
}

/**
 * Re-resolve the path's store under the caller's own scope. Returns the row WITH the caller's role;
 * an invisible store throws the same `404` a missing one does.
 */
async function resolveStore(db: DbHandle, userId: string, storeId: string): Promise<StoreWithRole> {
  const store = await withUserScope(db, userId, (scope) =>
    storesRepository.getForUser(scope, storeId),
  );
  if (!store) throw storeNotFound();
  return store;
}

/** Visible but under-privileged: `403`, never `404` (the caller already knows the store exists). */
function assertManager(store: StoreWithRole, action: string): void {
  if (!isManagerRole(store.role)) {
    throw new AppError('FORBIDDEN', `only an organisation owner or admin can ${action}`, {
      details: { reason: 'manager_role_required', role: store.role },
    });
  }
}

export const productRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/stores/:id/products',
    {
      schema: {
        params: storeIdParamsSchema,
        querystring: productListQuerySchema,
        response: { 200: productListSchema },
      },
    },
    async (request) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      const { status, limit, cursor } = request.query;
      const page = await withStoreScope(app.db, store.id, (scope) =>
        productsRepository.list(scope, { status, limit, cursor }),
      );
      return { items: page.items.map(toProductDto), nextCursor: page.nextCursor };
    },
  );

  app.post(
    '/stores/:id/products',
    {
      config: { rateLimit: PRODUCT_WRITE_RATE_LIMIT },
      schema: {
        params: storeIdParamsSchema,
        body: createProductBodySchema,
        response: { 201: productDtoSchema },
      },
    },
    async (request, reply) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      assertManager(store, 'create a product');
      const body = request.body;
      const product = await withStoreScope(
        app.db,
        store.id,
        (scope) =>
          productsRepository.create(
            scope,
            {
              slug: body.slug,
              title: body.title,
              description: body.description,
              priceMinor: body.priceMinor,
            },
            { userId },
          ),
        // `currency` is intentionally absent from the body AND from this call: the repository takes
        // it from the scoped store row (M2 design §5.3).
      );
      request.log.info(
        { userId, storeId: store.id, productId: product.id, slug: product.slug },
        'product created',
      );
      return reply.status(201).send(toProductDto(product));
    },
  );

  app.get(
    '/stores/:id/products/:productId',
    { schema: { params: productParamsSchema, response: { 200: productDtoSchema } } },
    async (request) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      const product = await withStoreScope(app.db, store.id, (scope) =>
        productsRepository.getById(scope, request.params.productId),
      );
      if (!product) throw productNotFound();
      return toProductDto(product);
    },
  );

  app.patch(
    '/stores/:id/products/:productId',
    {
      config: { rateLimit: PRODUCT_WRITE_RATE_LIMIT },
      schema: {
        params: productParamsSchema,
        body: updateProductBodySchema,
        response: { 200: productDtoSchema },
      },
    },
    async (request) => {
      const { id: userId } = requireUser(request);
      const store = await resolveStore(app.db, userId, request.params.id);
      assertManager(store, 'edit a product');
      const productId = request.params.productId;
      const { status, ...fields } = request.body;
      const hasFields = Object.values(fields).some((value) => value !== undefined);

      // One transaction for both steps: a refused transition (slug fixed after publication,
      // forbidden arc, no verified asset) must roll the field update back with it.
      const product = await withStoreScope(
        app.db,
        store.id,
        async (scope): Promise<ProductRow | null> => {
          let current: ProductRow | null = null;
          if (hasFields) {
            current = await productsRepository.update(
              scope,
              productId,
              {
                title: fields.title,
                description: fields.description,
                priceMinor: fields.priceMinor,
                slug: fields.slug,
              },
              { userId },
            );
            if (!current) return null;
          }
          if (status !== undefined) {
            return productsRepository.transition(scope, productId, status, { userId });
          }
          // `updateProductBodySchema` requires at least one field, so `current` is set by now; the
          // read keeps the function total rather than relying on that refinement at runtime.
          return current ?? productsRepository.getById(scope, productId);
        },
      );
      if (!product) throw productNotFound();
      request.log.info(
        {
          userId,
          storeId: store.id,
          productId,
          status: product.status,
          fields: Object.keys(request.body),
        },
        'product updated',
      );
      return toProductDto(product);
    },
  );
};
