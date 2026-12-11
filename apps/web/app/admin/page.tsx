import type { Metadata } from 'next';

import { MilestonePlaceholder } from '@/components/milestone-placeholder';

export const metadata: Metadata = { title: 'Admin (arrives in M1)', robots: { index: false } };

export default function AdminPage() {
  return (
    <MilestonePlaceholder
      title="Admin"
      milestone="M1"
      description="Restricted platform support view. Nothing here is wired to data; there is no admin role yet."
      planned={[
        'Role-restricted access (platform operators only)',
        'Merchant suspension and failed-job monitoring (M4+)',
        'No unrestricted customer-data export, by design',
      ]}
    />
  );
}
