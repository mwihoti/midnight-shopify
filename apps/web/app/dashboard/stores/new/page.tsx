import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@veilcommerce/ui';
import type { Metadata } from 'next';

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
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">New store</h1>
        <p className="text-sm text-muted-foreground">
          {org !== undefined
            ? `The store is created in ${org.name} and starts as a draft that only your organisation can see.`
            : 'The store is created in the organisation you own and starts as a draft that only your organisation can see.'}
        </p>
      </div>
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle as="h2">Store details</CardTitle>
          <CardDescription>
            Only the name, the address and the pricing currency for now. Branding and the support
            contact live in the settings page; products arrive in M2.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <NewStoreForm />
        </CardContent>
      </Card>
    </section>
  );
}
