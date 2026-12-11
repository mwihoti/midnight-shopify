import { Badge } from '@veilcommerce/ui';
import Link from 'next/link';

import { ThemeToggle } from '@/components/theme-toggle';
import { PRIMARY_NAV, SITE_NAME } from '@/lib/site';
import type { Theme } from '@/lib/theme';

export interface SiteHeaderProps {
  initialTheme: Theme | undefined;
}

export function SiteHeader({ initialTheme }: SiteHeaderProps) {
  return (
    <header className="border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="mx-auto flex h-14 max-w-page items-center justify-between gap-4 px-gutter">
        <div className="flex items-center gap-3">
          <Link href="/" className="font-semibold tracking-tight">
            {SITE_NAME}
          </Link>
          <Badge variant="testnet" className="hidden sm:inline-flex">
            pre-alpha · testnet only
          </Badge>
        </div>

        <nav aria-label="Primary" className="flex items-center gap-1 sm:gap-2">
          {PRIMARY_NAV.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="rounded-md px-2 py-1 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              {link.label}
              {link.pending ? (
                <span className="ml-1 text-xs text-muted-foreground/70">({link.pending})</span>
              ) : null}
            </Link>
          ))}
          <ThemeToggle initialTheme={initialTheme} />
        </nav>
      </div>
    </header>
  );
}
