import { Button } from '@veilcommerce/ui';
import type { ReactNode } from 'react';

import { logoutAction } from '@/app/logout/actions';
import { NavLink } from '@/components/nav-link';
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
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2 shadow-card">
        <nav aria-label="Merchant" className="flex items-center gap-1">
          {MERCHANT_NAV.map((link) => (
            <NavLink
              key={link.href}
              href={link.href}
              label={link.label}
              className="font-medium"
            />
          ))}
        </nav>
        <div className="flex items-center gap-3 text-sm">
          <span className="hidden text-muted-foreground sm:inline">Signed in as</span>
          <span
            className="max-w-48 truncate font-medium sm:max-w-64"
            data-testid="merchant-email"
            title={user.email}
          >
            {user.email}
          </span>
          <form action={logoutAction} data-slot="logout-form">
            <Button type="submit" variant="ghost" size="sm">
              Sign out
            </Button>
          </form>
        </div>
      </div>
      <div className="py-8">{children}</div>
    </div>
  );
}
