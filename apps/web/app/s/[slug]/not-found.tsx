import { Button } from '@veilcommerce/ui';
import { Store } from 'lucide-react';
import Link from 'next/link';

/**
 * Shown for `/s/<slug>` when the API answers 404: the slug is malformed, unknown, or the store is
 * a draft or archived. One message for all three (design §4.2: no existence leak).
 */
export default function StorefrontNotFound() {
  return (
    <section className="mx-auto flex max-w-page flex-col items-center gap-4 px-gutter py-24 text-center">
      <span
        aria-hidden="true"
        className="grid size-12 place-items-center rounded-full bg-muted text-muted-foreground"
      >
        <Store className="size-5" />
      </span>
      <p className="font-mono text-sm text-muted-foreground">404</p>
      <h1 className="text-3xl font-semibold tracking-tight">No published store at this address</h1>
      <p className="max-w-prose text-muted-foreground">
        Check the link, or ask the seller for their storefront address. If this is your store, open
        it from your dashboard and publish it.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button asChild variant="outline">
          <Link href="/">Back to home</Link>
        </Button>
        <Button asChild variant="ghost">
          <Link href="/dashboard">Merchant dashboard</Link>
        </Button>
      </div>
    </section>
  );
}
