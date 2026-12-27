import type { Metadata } from 'next';

import { MilestonePlaceholder } from '@/components/milestone-placeholder';

export const metadata: Metadata = { title: 'Admin preview', robots: { index: false } };

export default function AdminPage() {
  return (
    <MilestonePlaceholder
      title="Admin"
      milestone="M6"
      description="A support view for the platform team. Nothing on this page reads live data yet, and there is no admin role in the app."
      planned={[
        'Access limited to platform operators',
        'Merchant suspension and stuck-job alerts',
        'No bulk customer export, on purpose',
      ]}
    />
  );
}
