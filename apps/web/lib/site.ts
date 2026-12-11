export const SITE_NAME = 'VeilCommerce';

/**
 * Plan sections 1 and 7 wording. Payments settle with the merchant's own provider; Midnight only
 * carries purchase entitlements. Never describe payments as private or anonymous.
 */
export const SITE_TAGLINE =
  'Branded storefronts for digital products, with privacy-preserving purchase entitlements on Midnight testnet.';
export const SITE_DESCRIPTION =
  'VeilCommerce lets merchants sell digital products from branded storefronts. Buyers pay through the merchant’s own crypto payment provider; VeilCommerce issues privacy-preserving purchase entitlements on the Midnight test network. Payments settle with your provider.';

/** Shown next to the name everywhere until the project leaves pre-alpha. */
export const PRE_ALPHA_LABEL = 'provisional name · pre-alpha · testnet only';

export interface NavLink {
  href: string;
  label: string;
  /** Milestone that makes the route functional; undefined when it works today. */
  pending?: 'M1';
}

export const PRIMARY_NAV: readonly NavLink[] = [
  { href: '/pricing', label: 'Pricing' },
  { href: '/dashboard', label: 'Dashboard', pending: 'M1' },
  { href: '/login', label: 'Log in', pending: 'M1' },
  { href: '/register', label: 'Register', pending: 'M1' },
];

export const EXTERNAL_LINKS = {
  midnightDocs: 'https://docs.midnight.network/',
  midnightHelloWorld: 'https://docs.midnight.network/getting-started/hello-world',
} as const;

/** Path-based storefront routing (plan section 5). */
export function storePath(slug: string): string {
  return `/s/${encodeURIComponent(slug)}`;
}

export function productPath(storeSlug: string, productSlug: string): string {
  return `${storePath(storeSlug)}/products/${encodeURIComponent(productSlug)}`;
}
