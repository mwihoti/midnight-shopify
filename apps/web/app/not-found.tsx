import { Button } from '@veilcommerce/ui';
import { Compass } from 'lucide-react';
import Link from 'next/link';

export default function NotFound() {
  return (
    <section className="mx-auto flex max-w-page flex-col items-center gap-4 px-gutter py-24 text-center">
      <span
        aria-hidden="true"
        className="grid size-12 place-items-center rounded-full bg-muted text-muted-foreground"
      >
        <Compass className="size-5" />
      </span>
      <p className="font-mono text-sm text-muted-foreground">404</p>
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="max-w-prose text-muted-foreground">
        That address doesn&apos;t lead anywhere. It may have moved, or the store may not be
        published yet.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button asChild>
          <Link href="/">Back to home</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/dashboard">Merchant dashboard</Link>
        </Button>
      </div>
    </section>
  );
}
