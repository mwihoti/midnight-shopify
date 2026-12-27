import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { MerchantShell } from '@/components/merchant-shell';
import { requireUser } from '@/lib/session';

/** Merchant pages are private; keep them out of search even though crawl access is open. */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * Every route under /dashboard requires a session (M1 design §5.2). Anonymous visitors are sent
 * to `/login?next=%2Fdashboard`; layouts cannot see the exact pathname, so the section root is the
 * destination after login. The user comes from `GET /v1/auth/me`, memoised per request, so pages
 * below can call `getCurrentUser()` again for free.
 */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const me = await requireUser('/dashboard');
  return <MerchantShell user={me.user}>{children}</MerchantShell>;
}
