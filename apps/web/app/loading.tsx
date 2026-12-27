import { Skeleton } from '@veilcommerce/ui';

/** Route-level loading shell for navigations that hit a server component. */
export default function Loading() {
  return (
    <section className="mx-auto w-full max-w-page space-y-8 px-gutter py-12" aria-busy="true">
      <span className="sr-only">Loading page</span>
      <div className="space-y-3">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    </section>
  );
}
