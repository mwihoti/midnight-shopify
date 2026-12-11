import type { Metadata } from 'next';

import { MilestonePlaceholder } from '@/components/milestone-placeholder';

export const metadata: Metadata = { title: 'Register (arrives in M1)' };

export default function RegisterPage() {
  return (
    <MilestonePlaceholder
      title="Register"
      milestone="M1"
      description="Merchant registration with Supabase Auth, an organization and a first store."
      planned={[
        'Email sign-up and verification (Supabase Auth)',
        'Organization and membership creation',
        'Tenant isolation enforced on every read and write',
      ]}
    />
  );
}
