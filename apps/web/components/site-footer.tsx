import { Badge } from '@veilcommerce/ui';
import Link from 'next/link';

import { describeMidnightNetwork, type PublicEnv } from '@/lib/public-env';
import { EXTERNAL_LINKS, SITE_NAME } from '@/lib/site';

export interface SiteFooterProps {
  env: Pick<PublicEnv, 'NEXT_PUBLIC_APP_ENV' | 'NEXT_PUBLIC_MIDNIGHT_NETWORK_ID'>;
}

const PRODUCT_LINKS = [
  { href: '/pricing', label: 'Pricing' },
  { href: '/dashboard', label: 'Merchant dashboard' },
  { href: '/register', label: 'Create an account' },
] as const;

const RESOURCE_LINKS = [
  { href: EXTERNAL_LINKS.midnightDocs, label: 'Midnight docs' },
  { href: EXTERNAL_LINKS.midnightHelloWorld, label: 'Midnight hello world' },
] as const;

export function SiteFooter({ env }: SiteFooterProps) {
  return (
    <footer className="border-t border-border bg-muted/20">
      <div className="mx-auto grid max-w-page gap-8 px-gutter py-10 text-sm text-muted-foreground md:grid-cols-[1.5fr_1fr_1fr]">
        <div className="space-y-3">
          <p className="font-semibold tracking-tight text-foreground">{SITE_NAME}</p>
          <p className="max-w-sm">
            Storefronts for digital downloads. Buyers pay through your own provider, and Midnight
            carries a private receipt for what they bought.
          </p>
          <p className="max-w-sm text-xs">
            Early access on the Midnight test network. Payments settle with the merchant&apos;s own
            provider; nothing here hides or processes the payment itself.
          </p>
        </div>

        <nav aria-label="Product" className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-foreground">Product</p>
          <ul className="space-y-1.5">
            {PRODUCT_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  className="underline-offset-4 hover:text-foreground hover:underline"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <nav aria-label="Resources" className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-foreground">
            Resources
          </p>
          <ul className="space-y-1.5">
            {RESOURCE_LINKS.map((link) => (
              <li key={link.href}>
                <a
                  href={link.href}
                  rel="noreferrer"
                  target="_blank"
                  className="underline-offset-4 hover:text-foreground hover:underline"
                >
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>

      <div className="border-t border-border">
        <div className="mx-auto flex max-w-page flex-wrap items-center justify-between gap-3 px-gutter py-4 text-xs text-muted-foreground">
          <p>
            &copy; {new Date().getFullYear()} {SITE_NAME}. Built for independent sellers.
          </p>
          <div className="flex flex-wrap gap-2">
            <Badge variant="testnet">{describeMidnightNetwork(env)}</Badge>
            <Badge variant="outline">env: {env.NEXT_PUBLIC_APP_ENV}</Badge>
          </div>
        </div>
      </div>
    </footer>
  );
}
