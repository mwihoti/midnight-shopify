import { Button } from '@veilcommerce/ui';
import Link from 'next/link';

/**
 * Shown for `/s/<slug>` when the API answers 404: the slug is malformed, unknown, or the store is
 * a draft or archived. One message for all three (design §4.2: no existence leak).
 */
export default function StorefrontNotFound() {
  return (
    <section className="mx-auto flex max-w-page flex-col items-start gap-4 px-gutter py-24">
      <p className="font-mono text-sm text-muted-foreground">404</p>
      <h1 className="text-3xl font-semibold tracking-tight">No published store at this address</h1>
      <p className="max-w-prose text-muted-foreground">
        Either the address is wrong or the merchant has not published this store. If you run the
        store, publish it from its settings page in the dashboard.
      </p>
      <div className="flex gap-2">
        <Button asChild variant="outline">
          <Link href="/">Back to the landing page</Link>
        </Button>
        <Button asChild variant="ghost">
          <Link href="/dashboard">Merchant dashboard</Link>
        </Button>
      </div>
    </section>
  );
}
