'use client';

import { cn } from '@veilcommerce/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export interface NavLinkProps {
  href: string;
  label: string;
  /** Extra classes when the link is the active route. */
  activeClassName?: string;
  className?: string;
}

/** Header/footer link that highlights itself on the current route. */
export function NavLink({ href, label, activeClassName, className }: NavLinkProps) {
  const pathname = usePathname();
  const active = pathname === href || (href !== '/' && pathname.startsWith(`${href}/`));
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'rounded-md px-3 py-1.5 text-sm transition-colors',
        active
          ? 'bg-accent font-medium text-accent-foreground'
          : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
        active && activeClassName,
        className,
      )}
    >
      {label}
    </Link>
  );
}
