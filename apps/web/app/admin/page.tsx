import type { Metadata } from 'next';

import { MilestonePlaceholder } from '@/components/milestone-placeholder';

export const metadata: Metadata = { title: 'Admin (arrives in M4)', robots: { index: false } };

export default function AdminPage() {
  return (
    <MilestonePlaceholder
      title="Admin"
      milestone="M4"
      description="Restricted platform support view. Nothing here is wired to data; there is no admin role, and M1 does not add one."
      planned={[
        'Role-restricted access (platform operators only)',
        'Merchant suspension and failed-job monitoring',
        'No unrestricted customer-data export, by design',
      ]}
    />
  );
}
