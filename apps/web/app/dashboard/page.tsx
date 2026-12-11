import type { Metadata } from 'next';

import { MilestonePlaceholder } from '@/components/milestone-placeholder';

export const metadata: Metadata = { title: 'Dashboard (arrives in M1)' };

export default function DashboardPage() {
  return (
    <MilestonePlaceholder
      title="Dashboard"
      milestone="M1"
      description="Store selector and onboarding status for the signed-in merchant."
      planned={[
        'List of the merchant’s stores, scoped to their organization only',
        'Create a store: name, slug, currency, logo, publish',
        'Onboarding checklist (products, payments, publishing arrive in M2–M3)',
      ]}
    />
  );
}
