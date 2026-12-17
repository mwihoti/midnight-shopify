import type { Metadata } from 'next';

import { MilestonePlaceholder } from '@/components/milestone-placeholder';

export const metadata: Metadata = { title: 'Admin (arrives in M6)', robots: { index: false } };

export default function AdminPage() {
  return (
    <MilestonePlaceholder
      title="Admin"
      milestone="M6"
      description="Restricted platform support view. Nothing here is wired to data; there is no admin role. M4 shipped delivery and operations without it — the plan does not tie this page to a specific milestone row, and M6 (pilot hardening) is the last milestone before it, so that is where it lands."
      planned={[
        'Role-restricted access (platform operators only)',
        'Merchant suspension and failed-job monitoring',
        'No unrestricted customer-data export, by design',
      ]}
    />
  );
}
