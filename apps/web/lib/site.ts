import type { MilestoneId } from './milestones';

export const SITE_NAME = 'VeilCommerce';

/**
 * Plan sections 1 and 7 wording. Payments settle with the merchant's own provider; Midnight only
 * carries purchase entitlements. Never describe payments as private or anonymous.
 */
export const SITE_TAGLINE =
  'Your own storefront for digital downloads. Payouts land with your provider; receipts can live on the Midnight testnet.';
export const SITE_DESCRIPTION =
  'VeilCommerce is a storefront for digital products: upload a file, set a price, share one link. Buyers pay through your own payment provider and get their download right after payment. Every settled order can carry a private Midnight testnet receipt. Payments settle with your provider; VeilCommerce never holds funds.';

/** Shown next to the name everywhere until the project leaves pre-alpha. */
export const PRE_ALPHA_LABEL = 'provisional name · pre-alpha · testnet only';

export interface NavLink {
  href: string;
  label: string;
  /** Milestone that makes the route functional; undefined when it works today. */
  pending?: MilestoneId;
}

/** Site header. Since M1 every entry works; `pending` stays for routes added ahead of their milestone. */
export const PRIMARY_NAV: readonly NavLink[] = [
  { href: '/pricing', label: 'Pricing' },
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/login', label: 'Log in' },
  { href: '/register', label: 'Get started' },
];

/**
 * Secondary nav inside the merchant shell (`components/merchant-shell.tsx`, M1 design §5.2).
 *
 * Store-agnostic by construction: every entry must be reachable without a store id, so the M2
 * catalogue pages (`/dashboard/<storeId>/products`) are reached from the store itself and not from
 * here. Adding a store-scoped entry would mean passing the current store into the shell.
 */
export const MERCHANT_NAV: readonly NavLink[] = [
  { href: '/dashboard', label: 'Stores' },
  { href: '/dashboard/stores/new', label: 'New store' },
];

export const EXTERNAL_LINKS = {
  midnightDocs: 'https://docs.midnight.network/',
  midnightHelloWorld: 'https://docs.midnight.network/getting-started/hello-world',
} as const;

/** Path-based storefront routing (plan section 5). */
export function storePath(slug: string): string {
  return `/s/${encodeURIComponent(slug)}`;
}

/**
 * The PUBLIC product page, live since M2 (`app/s/[slug]/products/[productSlug]`): used by the
 * catalogue grid, the product detail breadcrumb and the dashboard's "View on storefront" link.
 *
 * It addresses a product by its slug and never by its id, and it is not the merchant edit page —
 * that is `productEditPath(storeId, productId)` in `lib/products/routes.ts`. Nothing derived from
 * this path can reach a file: an asset has no public address at all in M2 (ADR-0012 decision 6).
 */
export function productPath(storeSlug: string, productSlug: string): string {
  return `${storePath(storeSlug)}/products/${encodeURIComponent(productSlug)}`;
}
