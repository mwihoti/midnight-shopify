import { Button } from '@veilcommerce/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { logoutAction } from '@/app/logout/actions';
import { MERCHANT_NAV } from '@/lib/site';

export interface MerchantShellProps {
  /** From `GET /v1/auth/me`; the layout has already required a session. */
  user: { email: string };
  children: ReactNode;
}

/**
 * Merchant area frame (M1 design §5.2): secondary nav (Stores, New store), the signed-in email
 * and the sign-out form. Server component; the sign-out button is a plain form post to the
 * `logoutAction` server action, so it works without JavaScript and sends no inline script (CSP).
 * The pre-alpha site header and footer from the root layout stay around it.
 */
export function MerchantShell({ user, children }: MerchantShellProps) {
  return (
    <div className="mx-auto max-w-page px-gutter py-8" data-slot="merchant-shell">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <nav aria-label="Merchant" className="flex items-center gap-1 sm:gap-2">
          {MERCHANT_NAV.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="rounded-md px-2 py-1 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              {link.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-3 text-sm">
          <span className="text-muted-foreground" data-testid="merchant-email">
            {user.email}
          </span>
          <form action={logoutAction} data-slot="logout-form">
            <Button type="submit" variant="outline" size="sm">
              Sign out
            </Button>
          </form>
        </div>
      </div>
      <div className="py-8">{children}</div>
    </div>
  );
}
