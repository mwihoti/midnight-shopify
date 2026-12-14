/**
 * Store management and the public storefront lookup (M1 design §4.2).
 *
 *   GET   /v1/stores               200 { items: StoreDto[] }     caller's stores with their role
 *   POST  /v1/stores               201 StoreDto                  create a draft store
 *   GET   /v1/stores/:id           200 StoreDto                  404 when not visible (RLS, no leak)
 *   PATCH /v1/stores/:id           200 StoreDto                  settings, slug (draft only), status
 *   GET   /v1/public/stores/:slug  200 PublicStoreDto            published stores only; 404 otherwise
 *
 * Identity comes from `request.user` (session cookie) and every query runs under
 * `withUserScope(user.id)`; `orgId` in the create body is a SELECTOR that is re-checked against the
 * caller's memberships: an organisation the caller cannot see is `404 NOT_FOUND` (no existence
 * leak), one they belong to without a manager role is `403 FORBIDDEN`. When `orgId` is omitted the
 * organisation the caller owns (first by creation) is used; a caller who owns none gets a 400
 * naming the field. Repository `AppError`s (`CONFLICT` slug, `FORBIDDEN` member role,
 * `INVALID_STATE_TRANSITION` slug change outside draft) pass straight through to the envelope.
 */
import {
  isManagerRole,
  organizationsRepository,
  storesRepository,
  type UserScope,
  withPublicScope,
  withUserScope,
} from '@veilcommerce/db';
import {
  AppError,
  createStoreBodySchema,
  updateStoreBodySchema,
  uuidSchema,
} from '@veilcommerce/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import {
  publicStoreDtoSchema,
  storeDtoSchema,
  storeListSchema,
  toPublicStoreDto,
  toStoreDto,
} from '../../lib/dto.js';
import { requireUser } from '../../plugins/session.js';

const storeIdParamsSchema = z.object({ id: uuidSchema });

/** Loose on purpose: an invalid or reserved slug can never be a published store, so it is a 404. */
const publicSlugParamsSchema = z.object({ slug: z.string().min(1).max(128) });

/** Same body for missing, draft/archived (public route) and another tenant's store. */
export function storeNotFound(): AppError {
  return new AppError('NOT_FOUND', 'store not found');
}

/**
 * Resolve the organisation a new store goes into. `requested` is only a selector; the caller's
 * role in it is re-derived from memberships under their own scope.
 */
export async function resolveTargetOrg(
  scope: UserScope,
  requested: string | undefined,
): Promise<string> {
  if (requested === undefined) {
    const orgs = await organizationsRepository.listForUser(scope);
    const owned = orgs.find((org) => org.isOwner);
    if (!owned) {
      throw new AppError('VALIDATION_FAILED', 'orgId is required', {
        details: {
          issues: [
            // Same `path` convention as the zod validator issues (`/field`).
            {
              path: '/orgId',
              message: 'you own no organisation; pass the id of one you manage',
            },
          ],
        },
      });
    }
    return owned.id;
  }
  const role = await organizationsRepository.membershipRole(scope, requested);
  if (role === null) {
    throw new AppError('NOT_FOUND', 'organisation not found');
  }
  if (!isManagerRole(role)) {
    throw new AppError('FORBIDDEN', 'only an organisation owner or admin can create a store', {
      details: { reason: 'manager_role_required', role },
    });
  }
  return requested;
}

export const storeRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/stores', { schema: { response: { 200: storeListSchema } } }, async (request) => {
    const { id } = requireUser(request);
    const items = await withUserScope(app.db, id, (scope) => storesRepository.listForUser(scope));
    return { items: items.map(toStoreDto) };
  });

  app.post(
    '/stores',
    { schema: { body: createStoreBodySchema, response: { 201: storeDtoSchema } } },
    async (request, reply) => {
      const { id: userId } = requireUser(request);
      const body = request.body;
      const store = await withUserScope(app.db, userId, async (scope) => {
        const orgId = await resolveTargetOrg(scope, body.orgId);
        return storesRepository.create(scope, {
          orgId,
          slug: body.slug,
          name: body.name,
          currency: body.currency,
        });
      });
      request.log.info({ userId, storeId: store.id, orgId: store.orgId }, 'store created');
      return reply.status(201).send(toStoreDto(store));
    },
  );

  app.get(
    '/stores/:id',
    { schema: { params: storeIdParamsSchema, response: { 200: storeDtoSchema } } },
    async (request) => {
      const { id: userId } = requireUser(request);
      const store = await withUserScope(app.db, userId, (scope) =>
        storesRepository.getForUser(scope, request.params.id),
      );
      if (!store) throw storeNotFound();
      return toStoreDto(store);
    },
  );

  app.patch(
    '/stores/:id',
    {
      schema: {
        params: storeIdParamsSchema,
        body: updateStoreBodySchema,
        response: { 200: storeDtoSchema },
      },
    },
    async (request) => {
      const { id: userId } = requireUser(request);
      const storeId = request.params.id;
      const patch = request.body;
      const store = await withUserScope(app.db, userId, (scope) =>
        storesRepository.update(scope, storeId, {
          name: patch.name,
          description: patch.description,
          supportEmail: patch.supportEmail,
          themeJson: patch.themeJson,
          slug: patch.slug,
          status: patch.status,
        }),
      );
      if (!store) throw storeNotFound();
      request.log.info(
        { userId, storeId, status: store.status, fields: Object.keys(patch) },
        'store updated',
      );
      return toStoreDto(store);
    },
  );

  app.get(
    '/public/stores/:slug',
    { schema: { params: publicSlugParamsSchema, response: { 200: publicStoreDtoSchema } } },
    async (request) => {
      const store = await withPublicScope(app.db, (scope) =>
        storesRepository.findPublishedBySlug(scope, request.params.slug),
      );
      if (!store) throw storeNotFound();
      return toPublicStoreDto(store);
    },
  );
};
