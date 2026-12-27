import { Button } from '@veilcommerce/ui';
import { Menu, Store } from 'lucide-react';
import Link from 'next/link';

import { NavLink } from '@/components/nav-link';
import { ThemeToggle } from '@/components/theme-toggle';
import { PRIMARY_NAV, SITE_NAME } from '@/lib/site';
import type { Theme } from '@/lib/theme';

export interface SiteHeaderProps {
  initialTheme: Theme | undefined;
}

const CATALOGUE_LINK = PRIMARY_NAV.find((link) => link.href === '/register');
const BAR_LINKS = PRIMARY_NAV.filter((link) => link.href !== '/register');

/**
 * Sticky storefront/account header: brand mark, primary nav with active state, the theme toggle
 * and a single primary call to action. The mobile panel uses a native `<details>` disclosure so it
 * needs no client state and works before hydration.
 */
export function SiteHeader({ initialTheme }: SiteHeaderProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-border/80 bg-background/85 backdrop-blur-md supports-[backdrop-filter]:bg-background/70">
      <div className="mx-auto flex h-header max-w-page items-center justify-between gap-3 px-gutter">
        <div className="flex min-w-0 items-center gap-2">
          <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold tracking-tight">
            <span
              aria-hidden="true"
              className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground shadow-card"
            >
              <Store className="size-4" />
            </span>
            <span className="truncate">{SITE_NAME}</span>
          </Link>
          <span className="hidden rounded-md border border-dashed border-simulation-foreground/50 bg-simulation/40 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-simulation-foreground sm:inline">
            Early access
          </span>
        </div>

        <nav aria-label="Primary" className="hidden items-center gap-0.5 md:flex">
          {BAR_LINKS.map((link) => (
            <NavLink key={link.href} href={link.href} label={link.label} />
          ))}
        </nav>

        <div className="flex items-center gap-1.5">
          {CATALOGUE_LINK === undefined ? null : (
            <Button asChild size="sm" className="hidden sm:inline-flex">
              <Link href={CATALOGUE_LINK.href}>{CATALOGUE_LINK.label}</Link>
            </Button>
          )}
          <ThemeToggle initialTheme={initialTheme} />
          <details className="relative md:hidden">
            <summary
              className="grid size-9 cursor-pointer list-none place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&::-webkit-details-marker]:hidden"
              aria-label="Open navigation menu"
            >
              <Menu className="size-5" aria-hidden="true" />
            </summary>
            <nav
              aria-label="Mobile"
              className="absolute right-0 top-11 z-50 flex w-56 flex-col gap-1 rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-lift"
            >
              {PRIMARY_NAV.map((link) => (
                <NavLink
                  key={link.href}
                  href={link.href}
                  label={link.label}
                  className="px-3 py-2"
                />
              ))}
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}
