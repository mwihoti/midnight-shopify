import { Badge } from '@veilcommerce/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { CredentialPanel } from '@/components/CredentialPanel';
import { isDeveloperRouteEnabled } from '@/lib/dev-routes';
import { getPublicEnv } from '@/lib/public-env';

export const metadata: Metadata = {
  title: 'Privacy credential — developer preview',
  robots: { index: false, follow: false },
};

const PREVIEW = {
  storeSlug: 'preview-store',
  orderId: '6f1c2b7e-3d4a-4b8c-9e0f-000000000001',
  entitlementId: '6f1c2b7e-3d4a-4b8c-9e0f-000000000002',
} as const;

/**
 * Developer-only route: mounts the buyer credential panel against a fixed, non-existent order so the island
 * can be exercised in a browser without a paid order. Gated like /dev/hushh-pay (APP_ENV=local only).
 */
export default function CredentialPanelDevPage() {
  const env = getPublicEnv();
  if (
    !isDeveloperRouteEnabled({
      publicAppEnv: env.NEXT_PUBLIC_APP_ENV,
      serverAppEnv: process.env.APP_ENV,
    })
  ) {
    notFound();
  }

  return (
    <section className="mx-auto max-w-page space-y-6 px-gutter py-12">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="simulation" data-testid="developer-preview-badge">
          DEVELOPER PREVIEW
        </Badge>
        <Badge variant="outline">TEST NETWORK</Badge>
      </div>
      <CredentialPanel {...PREVIEW} />
    </section>
  );
}
