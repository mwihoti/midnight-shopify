/**
 * Row -> DTO mapping for the M1 routes (design §4.2). Dates become ISO-8601 UTC strings; the
 * public projection never carries ids or the organisation. The zod response schemas next to each
 * mapper are what fastify-type-provider-zod serialises with, so a field that is not declared here
 * cannot reach a client even if a repository row grows one.
 */
import type {
  AccountUser,
  OrganizationForUser,
  PublicStoreRow,
  StoreWithRole,
} from '@veilcommerce/db';
import {
  type AuthUserDto,
  type MeDto,
  membershipRoleSchema,
  type OrgSummaryDto,
  type PublicStoreDto,
  type RegisterResponseDto,
  type StoreDto,
  type StoreTheme,
  storeStatusSchema,
  storeThemeSchema,
  uuidSchema,
} from '@veilcommerce/shared';
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Response schemas (serialisation side). `satisfies z.ZodType<Dto>` keeps them aligned with the
// shared DTO interfaces at compile time.
// ---------------------------------------------------------------------------

const isoDate = z.string();

export const authUserSchema = z.object({
  id: uuidSchema,
  email: z.string(),
}) satisfies z.ZodType<AuthUserDto>;

export const userSchema = authUserSchema.extend({ createdAt: isoDate });

export const orgSummarySchema = z.object({
  id: uuidSchema,
  name: z.string(),
  role: membershipRoleSchema,
}) satisfies z.ZodType<OrgSummaryDto>;

export const registerResponseSchema = z.object({
  user: authUserSchema,
  org: orgSummarySchema.pick({ id: true, name: true }),
}) satisfies z.ZodType<RegisterResponseDto>;

export const loginResponseSchema = z.object({ user: authUserSchema });

export const meResponseSchema = z.object({
  user: userSchema,
  orgs: z.array(orgSummarySchema),
}) satisfies z.ZodType<MeDto>;

export const storeDtoSchema = z.object({
  id: uuidSchema,
  orgId: uuidSchema,
  slug: z.string(),
  name: z.string(),
  status: storeStatusSchema,
  currency: z.string(),
  description: z.string().nullable(),
  supportEmail: z.string().nullable(),
  themeJson: storeThemeSchema,
  publishedAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  role: membershipRoleSchema,
}) satisfies z.ZodType<StoreDto>;

export const storeListSchema = z.object({ items: z.array(storeDtoSchema) });

export const publicStoreDtoSchema = z.object({
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  currency: z.string(),
  themeJson: storeThemeSchema,
  supportEmail: z.string().nullable(),
}) satisfies z.ZodType<PublicStoreDto>;

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

/**
 * `theme_json` holds sanitised tokens written through `storeThemeSchema`; anything else in the
 * column (older seed data, a future token set) is dropped rather than rendered into a storefront.
 */
export function toStoreTheme(json: unknown): StoreTheme {
  const parsed = storeThemeSchema.safeParse(json);
  return parsed.success ? parsed.data : {};
}

export function toAuthUserDto(user: Pick<AccountUser, 'id' | 'email'>): AuthUserDto {
  return { id: user.id, email: user.email };
}

export function toUserDto(user: AccountUser): MeDto['user'] {
  return { id: user.id, email: user.email, createdAt: user.createdAt.toISOString() };
}

export function toOrgSummaryDto(org: OrganizationForUser): OrgSummaryDto {
  return { id: org.id, name: org.name, role: org.role };
}

export function toStoreDto(store: StoreWithRole): StoreDto {
  return {
    id: store.id,
    orgId: store.orgId,
    slug: store.slug,
    name: store.name,
    status: store.status,
    currency: store.currency,
    description: store.description,
    supportEmail: store.supportEmail,
    themeJson: toStoreTheme(store.themeJson),
    publishedAt: store.publishedAt?.toISOString() ?? null,
    createdAt: store.createdAt.toISOString(),
    updatedAt: store.updatedAt.toISOString(),
    role: store.role,
  };
}

/** Public projection: no `id`, no `orgId`, no timestamps (design §4.2). */
export function toPublicStoreDto(store: PublicStoreRow): PublicStoreDto {
  return {
    slug: store.slug,
    name: store.name,
    description: store.description,
    currency: store.currency,
    themeJson: toStoreTheme(store.themeJson),
    supportEmail: store.supportEmail,
  };
}
