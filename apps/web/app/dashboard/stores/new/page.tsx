import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@veilcommerce/ui';
import type { Metadata } from 'next';

import { PageHeader } from '@/components/page-header';
import { NewStoreForm } from '@/components/store-forms';
import { requireUser } from '@/lib/session';
import { NEW_STORE_PATH } from '@/lib/stores/routes';

export const metadata: Metadata = { title: 'New store' };

/**
 * Create a store (M1 design §5.2): name, slug (pre-filled from the name on the client), currency.
 * The server action validates with `createStoreBodySchema` and calls `POST /v1/stores`; the new
 * store starts as a draft and the browser lands on its settings page.
 */
export default async function NewStorePage() {
  const me = await requireUser(NEW_STORE_PATH);
  const org = me.orgs.length === 1 ? me.orgs[0] : undefined;

  return (
    <section className="space-y-6" data-slot="new-store">
      <PageHeader
        title="New store"
        breadcrumbs={[
          { href: '/dashboard', label: 'Stores' },
          { label: 'New store' },
        ]}
        description={
          org !== undefined
            ? `This store will live in ${org.name}. It starts as a private draft until you publish it.`
            : 'This store starts as a private draft until you publish it, so you can build it at your own pace.'
        }
      />
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle as="h2">Store details</CardTitle>
          <CardDescription>
            Name, address and currency to start. You can add a description, support email and
            accent colour from the settings page right after.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <NewStoreForm />
        </CardContent>
      </Card>
    </section>
  );
}
