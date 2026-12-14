import { Button } from '@veilcommerce/ui';
import Link from 'next/link';

export default function NotFound() {
  return (
    <section className="mx-auto flex max-w-page flex-col items-start gap-4 px-gutter py-24">
      <p className="font-mono text-sm text-muted-foreground">404</p>
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="max-w-prose text-muted-foreground">
        Published storefronts live at <code>/s/[slug]</code>; product pages, orders and account
        pages arrive in later milestones.
      </p>
      <Button asChild variant="outline">
        <Link href="/">Back to the landing page</Link>
      </Button>
    </section>
  );
}
