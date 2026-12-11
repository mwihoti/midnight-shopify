/**
 * Zod primitives shared across the API surface (plan section 4 data model rules).
 */
import { z } from 'zod';

/** RFC 4122 UUID (any version); lowercased for stable comparisons. */
export const uuidSchema = z.uuid().toLowerCase();
export type Uuid = z.infer<typeof uuidSchema>;

export const SLUG_MIN_LENGTH = 3;
export const SLUG_MAX_LENGTH = 63;
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Path segments owned by the platform (plan section 5 routes). A store slug must never collide
 * with them because stores are addressed as `/s/[slug]` today and may move to subdomains later,
 * where `www`, `api`, `admin` etc. would clash with infrastructure hosts.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'app',
  'account',
  'assets',
  'auth',
  'checkout',
  'cart',
  'dashboard',
  'docs',
  'help',
  'login',
  'logout',
  'mail',
  'orders',
  'pricing',
  'products',
  'public',
  'register',
  's',
  'static',
  'status',
  'store',
  'stores',
  'support',
  'v1',
  'veilcommerce',
  'webhooks',
  'www',
]);

/**
 * Generic slug: lowercase ASCII letters, digits and single hyphens, 3-63 chars, no leading or
 * trailing hyphen. Used for product slugs (unique per store).
 */
export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(SLUG_MIN_LENGTH, `slug must be at least ${SLUG_MIN_LENGTH} characters`)
  .max(SLUG_MAX_LENGTH, `slug must be at most ${SLUG_MAX_LENGTH} characters`)
  .regex(SLUG_PATTERN, 'slug may contain only lowercase letters, digits and single hyphens');
export type Slug = z.infer<typeof slugSchema>;

/** Store slug: globally unique and never a reserved platform path. */
export const storeSlugSchema = slugSchema.refine((value) => !RESERVED_SLUGS.has(value), {
  message: 'slug is reserved',
});
export type StoreSlug = z.infer<typeof storeSlugSchema>;

/** Product slug: unique within a store; reserved words are allowed since the path is nested. */
export const productSlugSchema = slugSchema;

/** Normalise free text into a slug candidate (may still fail validation if too short). */
export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/g, '');
}

/** Email, trimmed and lowercased. Max 254 per RFC 5321. */
export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
export type Email = z.infer<typeof emailSchema>;

/** ISO 4217 alphabetic currency code (exactly three uppercase letters). */
export const currencyCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'currency must be a three-letter ISO 4217 code');
export type CurrencyCode = z.infer<typeof currencyCodeSchema>;

/** Positive integer quantity for cart lines (bounded to keep totals well inside safe ranges). */
export const quantitySchema = z.number().int().min(1).max(10_000);

/** Opaque idempotency key supplied by clients (plan section 5). */
export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9_\-:.]+$/);

/** Cursor pagination parameters. */
export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().trim().min(1).max(256).optional(),
});
export type Pagination = z.infer<typeof paginationSchema>;
