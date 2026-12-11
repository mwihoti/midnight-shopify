import type { Metadata } from 'next';

import { MilestonePlaceholder } from '@/components/milestone-placeholder';

export const metadata: Metadata = { title: 'Log in (arrives in M1)' };

export default function LoginPage() {
  return (
    <MilestonePlaceholder
      title="Log in"
      milestone="M1"
      description="Merchant sign-in. No session, cookie or credential handling exists in M0."
      planned={[
        'Supabase Auth sign-in with secure cookie settings',
        'CSRF protection for cookie-authenticated mutations',
        'Redirect to the merchant dashboard',
      ]}
    />
  );
}
