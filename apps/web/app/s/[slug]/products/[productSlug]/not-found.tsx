import { Button } from '@veilcommerce/ui';
import Link from 'next/link';

/**
 * Shown for `/s/<slug>/products/<productSlug>` when the API answers 404. One message for every
 * reason: the address is malformed, the product does not exist, it is a draft, it is archived, or
 * the store itself is not published (M2 design §7.2: unknown, draft and archived are one answer,
 * so the page cannot leak which). A route-local `not-found.tsx` cannot read the dynamic segments,
 * so it links to the landing page rather than guessing a store.
 */
export default function ProductNotFound() {
  return (
    <section className="mx-auto flex max-w-page flex-col items-start gap-4 px-gutter py-24">
      <p className="font-mono text-sm text-muted-foreground">404</p>
      <h1 className="text-3xl font-semibold tracking-tight">
        No published product at this address
      </h1>
      <p className="max-w-prose text-muted-foreground">
        Either the address is wrong or the merchant has not published this product. If you sell it,
        publish it from the product page in the dashboard.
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
