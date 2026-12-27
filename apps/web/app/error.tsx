'use client';

import { Alert, AlertDescription, AlertTitle, Button } from '@veilcommerce/ui';
import Link from 'next/link';

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <section className="mx-auto flex max-w-page flex-col items-start gap-4 px-gutter py-24">
      <p className="font-mono text-sm text-muted-foreground">Something went wrong</p>
      <h1 className="text-3xl font-semibold tracking-tight">This page could not load</h1>
      <p className="max-w-prose text-muted-foreground">
        The server returned an error while building this page. Try again, or head back to the home
        page if it keeps happening.
      </p>
      <Alert variant="destructive" className="max-w-2xl">
        <AlertTitle>Details</AlertTitle>
        <AlertDescription>
          {error.digest === undefined
            ? 'No error reference was recorded.'
            : `Reference: ${error.digest}`}
        </AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => reset()}>
          Try again
        </Button>
        <Button asChild variant="outline">
          <Link href="/">Back to home</Link>
        </Button>
      </div>
    </section>
  );
}
